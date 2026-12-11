#pragma once

#include "wil/executor/protocol.hpp"

#include <filesystem>
#include <string>
#include <vector>

namespace wil::executor {

enum class ResourceAccess {
    read,
    write,
    read_write,
};

struct ArgumentRule {
    ArgumentKind kind{ArgumentKind::literal};
    std::wstring literal;
    ResourceAccess path_access{ResourceAccess::read};
};

struct CommandDefinition {
    std::string command_id;
    std::wstring executable_path;
    std::vector<ArgumentRule> arguments;
};

struct ResourceRoot {
    std::wstring path;
    ResourceAccess access{ResourceAccess::read};
};

struct ResourceScope {
    std::vector<std::wstring> working_directory_roots;
    std::vector<ResourceRoot> path_roots;
};

struct ExecutorPolicy {
    std::vector<CommandDefinition> commands;
    ResourceScope scope;
};

struct ValidatedLaunch {
    AttemptKey key;
    std::string command_id;
    std::wstring executable_path;
    std::wstring working_directory;
    std::vector<std::wstring> arguments;
};

struct PolicyResult {
    bool allowed{false};
    ValidatedLaunch launch;
    std::string code;
};

PolicyResult validate_prepare_request(const PrepareRequest& request,
                                      const ExecutorPolicy& policy);

}  // namespace wil::executor
