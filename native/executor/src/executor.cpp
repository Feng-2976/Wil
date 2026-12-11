#include "wil/executor/executor.hpp"

#include <functional>
#include <utility>

namespace wil::executor {

std::size_t AttemptKeyHash::operator()(const AttemptKey& key) const noexcept {
    const auto first = std::hash<std::string>{}(key.operation_id);
    const auto second = std::hash<std::string>{}(key.attempt_id);
    return first ^ (second + 0x9e3779b9U + (first << 6U) + (first >> 2U));
}

Executor::Executor(ExecutorPolicy policy, std::shared_ptr<ProcessController> controller)
    : policy_(std::move(policy)), controller_(std::move(controller)) {}

OperationResponse Executor::prepare(const PrepareRequest& request) {
    auto validation = validate_prepare_request(request, policy_);
    if (!validation.allowed) {
        return {protocol_version, request.key, AttemptStatus::rejected, validation.code};
    }

    std::lock_guard<std::mutex> lock(mutex_);
    const auto found = attempts_.find(request.key);
    if (found != attempts_.end()) {
        const auto& existing = found->second;
        if (existing.prepare_request_id != request.request_id ||
            existing.launch.command_id != validation.launch.command_id ||
            existing.launch.executable_path != validation.launch.executable_path ||
            existing.launch.working_directory != validation.launch.working_directory ||
            existing.launch.arguments != validation.launch.arguments) {
            return {protocol_version, request.key, AttemptStatus::rejected,
                    "attempt_identity_conflict"};
        }
        return {protocol_version, request.key, existing.status, "idempotent_replay"};
    }

    AttemptRecord record;
    record.launch = std::move(validation.launch);
    record.prepare_request_id = request.request_id;
    attempts_.emplace(request.key, std::move(record));
    return {protocol_version, request.key, AttemptStatus::prepared, "prepared_without_side_effect"};
}

OperationResponse Executor::launch_commit(const CommitRequest& request) {
    if (request.key.operation_id.empty() || request.key.attempt_id.empty() ||
        request.request_id.empty() || request.commit_id.empty()) {
        return {protocol_version, request.key, AttemptStatus::rejected, "invalid_identity"};
    }

    ValidatedLaunch launch;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        const auto found = attempts_.find(request.key);
        if (found == attempts_.end()) {
            return {protocol_version, request.key, AttemptStatus::unknown, "attempt_not_found"};
        }

        auto& record = found->second;
        if (!record.commit_id.empty() && record.commit_id != request.commit_id) {
            return {protocol_version, request.key, AttemptStatus::rejected,
                    "commit_identity_conflict"};
        }
        if (record.status != AttemptStatus::prepared) {
            return {protocol_version, request.key, record.status, "idempotent_replay"};
        }

        record.commit_id = request.commit_id;
        record.status = AttemptStatus::accepted;
        record.commit_in_progress = true;
        launch = record.launch;
    }

    const auto started = controller_->start(launch);

    bool cancel_after_start = false;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        const auto found = attempts_.find(request.key);
        if (found == attempts_.end()) {
            return {protocol_version, request.key, AttemptStatus::unknown, "attempt_state_lost"};
        }
        auto& record = found->second;
        cancel_after_start = record.status == AttemptStatus::cancel_requested;
        record.commit_in_progress = false;
        if (started.status == AttemptStatus::started || started.status == AttemptStatus::unknown ||
            started.status == AttemptStatus::failed || started.status == AttemptStatus::rejected) {
            record.status = started.status;
        } else {
            record.status = AttemptStatus::unknown;
        }
    }

    if (cancel_after_start &&
        (started.status == AttemptStatus::started || started.status == AttemptStatus::unknown)) {
        const auto cancelled = controller_->cancel(request.key);
        std::lock_guard<std::mutex> lock(mutex_);
        const auto found = attempts_.find(request.key);
        if (found == attempts_.end()) {
            return {protocol_version, request.key, AttemptStatus::unknown, "attempt_state_lost"};
        }
        found->second.status = cancelled.status;
        return {protocol_version, request.key, cancelled.status, cancelled.code};
    }

    std::lock_guard<std::mutex> lock(mutex_);
    const auto found = attempts_.find(request.key);
    if (found == attempts_.end()) {
        return {protocol_version, request.key, AttemptStatus::unknown, "attempt_state_lost"};
    }
    return {protocol_version, request.key, found->second.status, started.code};
}

OperationResponse Executor::query(const AttemptKey& key) {
    AttemptStatus recorded_status = AttemptStatus::unknown;
    bool should_query_process = false;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        const auto found = attempts_.find(key);
        if (found == attempts_.end()) {
            return {protocol_version, key, AttemptStatus::unknown, "attempt_not_found"};
        }
        recorded_status = found->second.status;
        should_query_process = recorded_status == AttemptStatus::started ||
                               recorded_status == AttemptStatus::cancel_requested ||
                               recorded_status == AttemptStatus::unknown;
        if (!should_query_process) {
            return {protocol_version, key, recorded_status, "recorded_state"};
        }
    }

    const auto process = controller_->query(key);
    std::lock_guard<std::mutex> lock(mutex_);
    const auto found = attempts_.find(key);
    if (found == attempts_.end()) {
        return {protocol_version, key, AttemptStatus::unknown, "attempt_state_lost"};
    }
    found->second.status = process.status;
    return {protocol_version, key, process.status, process.code, process.exit_code,
            process.has_exit_code};
}

OperationResponse Executor::cancel(const AttemptKey& key) {
    bool commit_in_progress = false;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        const auto found = attempts_.find(key);
        if (found == attempts_.end()) {
            return {protocol_version, key, AttemptStatus::unknown, "attempt_not_found"};
        }
        if (found->second.status == AttemptStatus::prepared) {
            found->second.status = AttemptStatus::cancelled;
            return {protocol_version, key, AttemptStatus::cancelled,
                    "cancelled_before_commit"};
        }
        if (found->second.status == AttemptStatus::cancelled ||
            found->second.status == AttemptStatus::exited ||
            found->second.status == AttemptStatus::failed ||
            found->second.status == AttemptStatus::rejected) {
            return {protocol_version, key, found->second.status, "already_terminal"};
        }
        if (found->second.status == AttemptStatus::accepted &&
            found->second.commit_in_progress) {
            found->second.status = AttemptStatus::cancel_requested;
            commit_in_progress = true;
        }
    }

    if (commit_in_progress) {
        return {protocol_version, key, AttemptStatus::cancel_requested,
                "cancel_deferred_until_start_result"};
    }

    const auto cancelled = controller_->cancel(key);
    std::lock_guard<std::mutex> lock(mutex_);
    const auto found = attempts_.find(key);
    if (found == attempts_.end()) {
        return {protocol_version, key, AttemptStatus::unknown, "attempt_state_lost"};
    }
    found->second.status = cancelled.status;
    return {protocol_version, key, cancelled.status, cancelled.code};
}

}  // namespace wil::executor
