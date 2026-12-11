#pragma once

#include "wil/executor/policy.hpp"

#include <memory>
#include <mutex>
#include <unordered_map>

namespace wil::executor {

struct ProcessStartResult {
    AttemptStatus status{AttemptStatus::unknown};
    std::string code;
};

struct ProcessQueryResult {
    AttemptStatus status{AttemptStatus::unknown};
    std::uint32_t exit_code{0};
    bool has_exit_code{false};
    std::string code;
};

struct ProcessCancelResult {
    AttemptStatus status{AttemptStatus::unknown};
    std::string code;
};

class ProcessController {
public:
    virtual ~ProcessController() = default;
    virtual ProcessStartResult start(const ValidatedLaunch& launch) = 0;
    virtual ProcessQueryResult query(const AttemptKey& key) = 0;
    virtual ProcessCancelResult cancel(const AttemptKey& key) = 0;
};

class Executor {
public:
    Executor(ExecutorPolicy policy, std::shared_ptr<ProcessController> controller);

    OperationResponse prepare(const PrepareRequest& request);
    OperationResponse launch_commit(const CommitRequest& request);
    OperationResponse query(const AttemptKey& key);
    OperationResponse cancel(const AttemptKey& key);

private:
    struct AttemptRecord {
        ValidatedLaunch launch;
        std::string prepare_request_id;
        std::string commit_id;
        AttemptStatus status{AttemptStatus::prepared};
        bool commit_in_progress{false};
    };

    ExecutorPolicy policy_;
    std::shared_ptr<ProcessController> controller_;
    std::mutex mutex_;
    std::unordered_map<AttemptKey, AttemptRecord, AttemptKeyHash> attempts_;
};

}  // namespace wil::executor
