#include "wil/executor/named_pipe_acl_policy.hpp"

namespace wil::executor {

NamedPipeAclPolicy CurrentUserPipeAclPolicy::policy() const noexcept {
    return {};
}

}  // namespace wil::executor
