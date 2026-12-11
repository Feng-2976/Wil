export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "type-enum": [
      2,
      "always",
      [
        "feat",
        "fix",
        "docs",
        "spec",
        "chore",
        "build",
        "ci",
        "refactor",
        "perf",
        "test",
        "revert",
        "style"
      ]
    ],
    "subject-empty": [2, "never"],
    "subject-case": [0]
  }
};
