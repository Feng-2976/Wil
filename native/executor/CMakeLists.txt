cmake_minimum_required(VERSION 3.22)

project(wil_executor_prototype LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(wil_executor_core
    src/policy.cpp
    src/executor.cpp
    src/named_pipe_acl_policy.cpp
)

target_include_directories(wil_executor_core PUBLIC include)
target_compile_features(wil_executor_core PUBLIC cxx_std_17)

if(MSVC)
    target_compile_options(wil_executor_core PRIVATE /W4 /permissive-)
else()
    target_compile_options(wil_executor_core PRIVATE -Wall -Wextra -Wpedantic -Wconversion)
endif()

if(WIN32)
    add_library(wil_executor_win32 src/win32_process_controller.cpp)
    target_include_directories(wil_executor_win32 PUBLIC include)
    target_link_libraries(wil_executor_win32 PUBLIC wil_executor_core)
    target_compile_features(wil_executor_win32 PUBLIC cxx_std_17)
    if(MSVC)
        target_compile_options(wil_executor_win32 PRIVATE /W4 /permissive-)
    else()
        target_compile_options(wil_executor_win32 PRIVATE -Wall -Wextra -Wpedantic -Wconversion)
    endif()
endif()

include(CTest)
if(BUILD_TESTING)
    add_executable(wil_executor_tests tests/executor_tests.cpp)
    target_link_libraries(wil_executor_tests PRIVATE wil_executor_core)
    add_test(NAME wil_executor_tests COMMAND wil_executor_tests)
endif()
