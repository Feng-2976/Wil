#pragma once

#include <cstdint>
#include <cstddef>
#include <string>
#include <vector>

namespace wil::executor {

inline constexpr std::uint32_t protocol_version = 1;

struct AttemptKey {
    std::string operation_id;
    std::string attempt_id;

    bool operator==(const AttemptKey& other) const noexcept {
        return operation_id == other.operation_id && attempt_id == other.attempt_id;
    }
};

struct AttemptKeyHash {
    std::size_t operator()(const AttemptKey& key) const noexcept;
};

enum class ArgumentKind {
    literal,
    resource_path,
};

struct CommandArgument {
    ArgumentKind kind{ArgumentKind::literal};
    std::wstring value;
};

struct PrepareRequest {
    AttemptKey key;
    std::string request_id;
    std::string command_id;
    std::wstring working_directory;
    std::vector<CommandArgument> arguments;
};

struct CommitRequest {
    AttemptKey key;
    std::string request_id;
    std::string commit_id;
};

enum class AttemptStatus {
    prepared,
    accepted,
    started,
    cancel_requested,
    cancelled,
    exited,
    failed,
    rejected,
    unknown,
};

struct OperationResponse {
    std::uint32_t version{protocol_version};
    AttemptKey key;
    AttemptStatus status{AttemptStatus::unknown};
    std::string code;
    std::uint32_t process_exit_code{0};
    bool has_process_exit_code{false};
};

}  // namespace wil::executor
