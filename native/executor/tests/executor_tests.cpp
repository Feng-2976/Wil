#include "wil/executor/executor.hpp"
#include "wil/executor/named_pipe_acl_policy.hpp"

#include <cstdlib>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

using namespace wil::executor;

void require(bool condition, const char* message) {
    if (!condition) {
        throw std::runtime_error(message);
    }
}

class FakeProcessController final : public ProcessController {
public:
    ProcessStartResult start(const ValidatedLaunch& launch) override {
        ++start_calls;
        last_launch = launch;
        return start_result;
    }

    ProcessQueryResult query(const AttemptKey&) override {
        ++query_calls;
        return query_result;
    }

    ProcessCancelResult cancel(const AttemptKey&) override {
        ++cancel_calls;
        return cancel_result;
    }

    int start_calls{0};
    int query_calls{0};
    int cancel_calls{0};
    ValidatedLaunch last_launch;
    ProcessStartResult start_result{AttemptStatus::started, "fake_started"};
    ProcessQueryResult query_result{AttemptStatus::started, 0, false, "fake_running"};
    ProcessCancelResult cancel_result{AttemptStatus::unknown, "fake_cancel_unknown"};
};

ExecutorPolicy test_policy() {
    ExecutorPolicy policy;
    policy.commands.push_back({
        "read-file",
        L"C:\\Windows\\System32\\type.exe",
        {{ArgumentKind::literal, L"--read", ResourceAccess::read},
         {ArgumentKind::resource_path, L"", ResourceAccess::read}},
    });
    policy.scope.working_directory_roots = {L"C:\\work"};
    policy.scope.path_roots = {{L"C:\\work\\repo", ResourceAccess::read}};
    return policy;
}

PrepareRequest valid_prepare() {
    return {{"operation-1", "attempt-1"}, "request-prepare-1", "read-file",
            L"C:\\work\\repo", {{ArgumentKind::literal, L"--read"},
                                   {ArgumentKind::resource_path, L"C:\\work\\repo\\a.txt"}}};
}

void test_prepare_is_side_effect_free_and_validates_scope() {
    auto controller = std::make_shared<FakeProcessController>();
    Executor executor(test_policy(), controller);
    const auto prepared = executor.prepare(valid_prepare());
    require(prepared.status == AttemptStatus::prepared, "prepare should return prepared");
    require(controller->start_calls == 0, "prepare must not launch a process");

    auto out_of_scope = valid_prepare();
    out_of_scope.key = {"operation-2", "attempt-2"};
    out_of_scope.request_id = "request-prepare-2";
    out_of_scope.arguments[1].value = L"C:\\work\\repo-evil\\secret.txt";
    const auto rejected = executor.prepare(out_of_scope);
    require(rejected.status == AttemptStatus::rejected, "out-of-scope path must be rejected");
    require(rejected.code == "resource_path_out_of_scope", "resource rejection reason");
    require(controller->start_calls == 0, "rejected prepare must not launch");
}

void test_commit_is_idempotent_and_query_reports_state() {
    auto controller = std::make_shared<FakeProcessController>();
    Executor executor(test_policy(), controller);
    const auto request = valid_prepare();
    require(executor.prepare(request).status == AttemptStatus::prepared, "prepare fixture");

    const CommitRequest commit{request.key, "request-commit-1", "commit-1"};
    require(executor.launch_commit(commit).status == AttemptStatus::started,
            "first commit should start");
    require(executor.launch_commit(commit).status == AttemptStatus::started,
            "replayed commit should report existing state");
    require(controller->start_calls == 1, "replayed commit must not launch twice");
    require(controller->last_launch.executable_path == L"C:\\Windows\\System32\\type.exe",
            "launch must use the allowlisted executable");

    const auto queried = executor.query(request.key);
    require(queried.status == AttemptStatus::started, "query should report running process");
    require(controller->query_calls == 1, "query should reach process controller");
}

void test_unknown_is_preserved_and_cancel_is_best_effort() {
    auto controller = std::make_shared<FakeProcessController>();
    controller->start_result = {AttemptStatus::unknown, "start_reply_lost"};
    controller->cancel_result = {AttemptStatus::unknown, "cancel_unconfirmed"};
    Executor executor(test_policy(), controller);
    const auto request = valid_prepare();
    executor.prepare(request);
    const CommitRequest commit{request.key, "request-commit-1", "commit-1"};
    require(executor.launch_commit(commit).status == AttemptStatus::unknown,
            "ambiguous start must remain unknown");
    require(executor.cancel(request.key).status == AttemptStatus::unknown,
            "unconfirmed cancel must remain unknown");
    require(controller->start_calls == 1, "unknown start must not be replayed");

    const AttemptKey missing{"missing-operation", "missing-attempt"};
    require(executor.query(missing).status == AttemptStatus::unknown,
            "missing attempt query should be unknown");
}

void test_attempt_identity_conflict_and_pipe_policy() {
    auto controller = std::make_shared<FakeProcessController>();
    Executor executor(test_policy(), controller);
    const auto request = valid_prepare();
    require(executor.prepare(request).status == AttemptStatus::prepared, "prepare fixture");
    auto conflicting = request;
    conflicting.working_directory = L"C:\\work\\other";
    require(executor.prepare(conflicting).status == AttemptStatus::rejected,
            "same attempt with changed payload must be rejected");

    const CurrentUserPipeAclPolicy provider;
    const auto policy = provider.policy();
    require(policy.allow_current_user_only, "pipe policy is current-user-only");
    require(!policy.allow_remote_clients, "pipe policy rejects remote clients");
    require(policy.reject_null_dacl, "pipe policy rejects null DACL");
    require(policy.require_authenticated_owner, "pipe policy requires authenticated owner");
}

}  // namespace

int main() {
    try {
        test_prepare_is_side_effect_free_and_validates_scope();
        test_commit_is_idempotent_and_query_reports_state();
        test_unknown_is_preserved_and_cancel_is_best_effort();
        test_attempt_identity_conflict_and_pipe_policy();
        std::cout << "4 focused tests passed\n";
        return EXIT_SUCCESS;
    } catch (const std::exception& error) {
        std::cerr << "test failure: " << error.what() << '\n';
        return EXIT_FAILURE;
    }
}
