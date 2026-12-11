#include "wil/executor/win32_process_controller.hpp"

#ifndef _WIN32
#error "Win32ProcessController is only available on Windows."
#endif

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <algorithm>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>

namespace wil::executor {
namespace {

std::wstring quote_argument(const std::wstring& argument) {
    std::wstring result = L"\"";
    std::size_t backslashes = 0;
    for (const wchar_t character : argument) {
        if (character == L'\\') {
            ++backslashes;
            continue;
        }
        if (character == L'"') {
            result.append(backslashes * 2U + 1U, L'\\');
            result.push_back(L'"');
            backslashes = 0;
            continue;
        }
        result.append(backslashes, L'\\');
        backslashes = 0;
        result.push_back(character);
    }
    result.append(backslashes * 2U, L'\\');
    result.push_back(L'"');
    return result;
}

std::wstring make_command_line(const ValidatedLaunch& launch) {
    std::wstring command_line = quote_argument(launch.executable_path);
    for (const auto& argument : launch.arguments) {
        command_line.push_back(L' ');
        command_line.append(quote_argument(argument));
    }
    return command_line;
}

struct ProcessEntry {
    HANDLE process{nullptr};
    HANDLE job{nullptr};

    ~ProcessEntry() {
        if (process != nullptr) {
            CloseHandle(process);
        }
        if (job != nullptr) {
            CloseHandle(job);
        }
    }
};

}  // namespace

struct Win32ProcessController::Impl {
    std::mutex mutex;
    std::unordered_map<AttemptKey, std::unique_ptr<ProcessEntry>, AttemptKeyHash> processes;
};

Win32ProcessController::Win32ProcessController() : impl_(std::make_unique<Impl>()) {}
Win32ProcessController::~Win32ProcessController() = default;

ProcessStartResult Win32ProcessController::start(const ValidatedLaunch& launch) {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    if (impl_->processes.find(launch.key) != impl_->processes.end()) {
        return {AttemptStatus::unknown, "attempt_already_has_process_record"};
    }

    auto entry = std::make_unique<ProcessEntry>();
    entry->job = CreateJobObjectW(nullptr, nullptr);
    if (entry->job == nullptr) {
        return {AttemptStatus::failed, "job_create_failed"};
    }

    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (SetInformationJobObject(entry->job, JobObjectExtendedLimitInformation, &limits,
                                 sizeof(limits)) == 0) {
        return {AttemptStatus::failed, "job_policy_setup_failed"};
    }

    std::wstring command_line = make_command_line(launch);
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    PROCESS_INFORMATION process_info{};
    wchar_t empty_environment[2] = {L'\0', L'\0'};
    const DWORD creation_flags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW;
    const BOOL created = CreateProcessW(
        launch.executable_path.c_str(), command_line.data(), nullptr, nullptr, FALSE,
        creation_flags, empty_environment, launch.working_directory.c_str(), &startup,
        &process_info);
    if (created == 0) {
        return {AttemptStatus::failed, "create_process_failed"};
    }

    CloseHandle(process_info.hThread);
    entry->process = process_info.hProcess;
    if (AssignProcessToJobObject(entry->job, entry->process) == 0) {
        TerminateProcess(entry->process, ERROR_ACCESS_DENIED);
        WaitForSingleObject(entry->process, 2000U);
        return {AttemptStatus::failed, "job_assignment_failed"};
    }

    HANDLE resume_thread = OpenThread(THREAD_SUSPEND_RESUME, FALSE, process_info.dwThreadId);
    if (resume_thread == nullptr) {
        TerminateJobObject(entry->job, ERROR_ACCESS_DENIED);
        WaitForSingleObject(entry->process, 2000U);
        return {AttemptStatus::failed, "resume_thread_open_failed"};
    }
    const DWORD resume_result = ResumeThread(resume_thread);
    CloseHandle(resume_thread);
    if (resume_result == static_cast<DWORD>(-1)) {
        TerminateJobObject(entry->job, ERROR_ACCESS_DENIED);
        WaitForSingleObject(entry->process, 2000U);
        return {AttemptStatus::failed, "process_resume_failed"};
    }

    impl_->processes.emplace(launch.key, std::move(entry));
    return {AttemptStatus::started, "process_started"};
}

ProcessQueryResult Win32ProcessController::query(const AttemptKey& key) {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    const auto found = impl_->processes.find(key);
    if (found == impl_->processes.end()) {
        return {AttemptStatus::unknown, 0, false, "process_not_found"};
    }
    const DWORD wait_result = WaitForSingleObject(found->second->process, 0U);
    if (wait_result == WAIT_TIMEOUT) {
        return {AttemptStatus::started, 0, false, "process_running"};
    }
    if (wait_result != WAIT_OBJECT_0) {
        return {AttemptStatus::unknown, 0, false, "process_query_failed"};
    }
    DWORD exit_code = 0;
    if (GetExitCodeProcess(found->second->process, &exit_code) == 0) {
        return {AttemptStatus::unknown, 0, false, "exit_code_unavailable"};
    }
    return {AttemptStatus::exited, exit_code, true, "process_exited"};
}

ProcessCancelResult Win32ProcessController::cancel(const AttemptKey& key) {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    const auto found = impl_->processes.find(key);
    if (found == impl_->processes.end()) {
        return {AttemptStatus::unknown, "process_not_found"};
    }
    if (WaitForSingleObject(found->second->process, 0U) == WAIT_OBJECT_0) {
        return {AttemptStatus::exited, "process_already_exited"};
    }
    if (TerminateJobObject(found->second->job, ERROR_CANCELLED) == 0) {
        return {AttemptStatus::unknown, "job_termination_unconfirmed"};
    }
    const DWORD wait_result = WaitForSingleObject(found->second->process, 2000U);
    if (wait_result == WAIT_OBJECT_0) {
        return {AttemptStatus::cancelled, "process_termination_confirmed"};
    }
    if (wait_result == WAIT_TIMEOUT) {
        return {AttemptStatus::cancel_requested, "process_termination_pending"};
    }
    return {AttemptStatus::unknown, "process_termination_unknown"};
}

}  // namespace wil::executor
