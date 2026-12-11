#pragma once

namespace wil::executor {

// Policy intent only. The prototype does not create a Named Pipe or enforce
// process isolation. A Win32 transport must apply and test this policy before
// it can claim that the pipe is protected.
struct NamedPipeAclPolicy {
    bool allow_current_user_only{true};
    bool allow_remote_clients{false};
    bool reject_null_dacl{true};
    bool require_authenticated_owner{true};
};

class NamedPipeAclProvider {
public:
    virtual ~NamedPipeAclProvider() = default;
    virtual NamedPipeAclPolicy policy() const noexcept = 0;
};

class CurrentUserPipeAclPolicy final : public NamedPipeAclProvider {
public:
    NamedPipeAclPolicy policy() const noexcept override;
};

}  // namespace wil::executor
