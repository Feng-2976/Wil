#pragma once

#include "wil/executor/executor.hpp"

#include <memory>

namespace wil::executor {

class Win32ProcessController final : public ProcessController {
public:
    Win32ProcessController();
    ~Win32ProcessController() override;

    Win32ProcessController(const Win32ProcessController&) = delete;
    Win32ProcessController& operator=(const Win32ProcessController&) = delete;

    ProcessStartResult start(const ValidatedLaunch& launch) override;
    ProcessQueryResult query(const AttemptKey& key) override;
    ProcessCancelResult cancel(const AttemptKey& key) override;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

}  // namespace wil::executor
