#include "wil/executor/policy.hpp"

#include <algorithm>
#include <cwctype>
#include <filesystem>
#include <system_error>

namespace wil::executor {
namespace {

std::wstring normalized_path(const std::wstring& value) {
    std::wstring slashes = value;
    std::replace(slashes.begin(), slashes.end(), L'/', L'\\');

    std::filesystem::path path(slashes);
    path = path.lexically_normal();
    std::wstring result = path.native();
    std::replace(result.begin(), result.end(), L'/', L'\\');
    std::transform(result.begin(), result.end(), result.begin(),
                   [](wchar_t character) { return std::towlower(character); });

    while (result.size() > 3 && result.back() == L'\\') {
        result.pop_back();
    }
    return result;
}

bool path_is_within(const std::wstring& candidate, const std::wstring& root) {
    const auto normalized_candidate = normalized_path(candidate);
    const auto normalized_root = normalized_path(root);
    if (normalized_candidate.empty() || normalized_root.empty()) {
        return false;
    }
    if (normalized_candidate == normalized_root) {
        return true;
    }
    if (normalized_candidate.size() <= normalized_root.size() ||
        normalized_candidate.compare(0, normalized_root.size(), normalized_root) != 0) {
        return false;
    }
    return normalized_root.back() == L'\\' ||
           normalized_candidate[normalized_root.size()] == L'\\';
}

bool access_allows(ResourceAccess granted, ResourceAccess required) {
    if (granted == ResourceAccess::read_write) {
        return true;
    }
    return granted == required;
}

bool is_absolute_windows_path(const std::wstring& value) {
    const bool drive_rooted = value.size() >= 3 && std::iswalpha(value[0]) &&
                              value[1] == L':' && value[2] == L'\\';
    const bool unc_rooted = value.size() > 5 && value[0] == L'\\' &&
                            value[1] == L'\\' && value[2] != L'\\';
    return drive_rooted || unc_rooted;
}

}  // namespace

PolicyResult validate_prepare_request(const PrepareRequest& request,
                                      const ExecutorPolicy& policy) {
    PolicyResult result;
    result.launch.key = request.key;

    if (request.key.operation_id.empty() || request.key.attempt_id.empty() ||
        request.request_id.empty() || request.command_id.empty()) {
        result.code = "invalid_identity";
        return result;
    }
    if (!is_absolute_windows_path(request.working_directory)) {
        result.code = "working_directory_must_be_absolute";
        return result;
    }

    const auto command = std::find_if(
        policy.commands.begin(), policy.commands.end(), [&](const CommandDefinition& item) {
            return item.command_id == request.command_id;
        });
    if (command == policy.commands.end() ||
        !is_absolute_windows_path(command->executable_path)) {
        result.code = "command_not_allowlisted";
        return result;
    }
    if (request.arguments.size() != command->arguments.size()) {
        result.code = "argument_shape_not_allowlisted";
        return result;
    }

    const bool working_directory_allowed = std::any_of(
        policy.scope.working_directory_roots.begin(),
        policy.scope.working_directory_roots.end(), [&](const std::wstring& root) {
            return path_is_within(request.working_directory, root);
        });
    if (!working_directory_allowed) {
        result.code = "working_directory_out_of_scope";
        return result;
    }

    result.launch.command_id = command->command_id;
    result.launch.executable_path = command->executable_path;
    result.launch.working_directory = request.working_directory;
    result.launch.arguments.reserve(request.arguments.size());

    for (std::size_t index = 0; index < request.arguments.size(); ++index) {
        const auto& input = request.arguments[index];
        const auto& rule = command->arguments[index];
        if (input.kind != rule.kind) {
            result.code = "argument_kind_not_allowlisted";
            return result;
        }
        if (input.kind == ArgumentKind::literal) {
            if (input.value != rule.literal) {
                result.code = "argument_value_not_allowlisted";
                return result;
            }
        } else {
            if (!is_absolute_windows_path(input.value)) {
                result.code = "resource_path_must_be_absolute";
                return result;
            }
            const bool resource_allowed = std::any_of(
                policy.scope.path_roots.begin(), policy.scope.path_roots.end(),
                [&](const ResourceRoot& root) {
                    return access_allows(root.access, rule.path_access) &&
                           path_is_within(input.value, root.path);
                });
            if (!resource_allowed) {
                result.code = "resource_path_out_of_scope";
                return result;
            }
        }
        result.launch.arguments.push_back(input.value);
    }

    result.allowed = true;
    result.code = "ok";
    return result;
}

}  // namespace wil::executor
