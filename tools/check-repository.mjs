import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

const forbiddenPatterns = [
  { expression: /[A-Za-z]:\\Users\\[^\\\s]+/i, category: "absolute user path" },
  {
    expression: /\b(?:sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/,
    category: "credential-like value"
  },
  {
    expression: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    category: "private key material"
  }
];

export function scanText(content) {
  const findings = [];
  const lines = content.split(/\r?\n/);

  for (const [lineIndex, line] of lines.entries()) {
    for (const pattern of forbiddenPatterns) {
      if (pattern.expression.test(line)) {
        findings.push({ line: lineIndex + 1, category: pattern.category });
      }
    }
  }

  return findings;
}

function gitPaths(...args) {
  return execFileSync("git", args, { cwd: repositoryRoot, encoding: "buffer" })
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
}

function checkTrackedTemporaryFiles() {
  const temporaryFiles = gitPaths("ls-files", "--cached", "-z").filter((path) =>
    path.replaceAll("\\", "/").startsWith("temp/")
  );

  if (temporaryFiles.length > 0) {
    return [`tracked files under temp/: ${temporaryFiles.length}`];
  }

  return [];
}

function checkLocalExclude() {
  if (!existsSync(join(repositoryRoot, "temp"))) {
    return [];
  }

  const excludePath = execFileSync("git", ["rev-parse", "--git-path", "info/exclude"], {
    cwd: repositoryRoot,
    encoding: "utf8"
  }).trim();
  const absoluteExcludePath = resolve(repositoryRoot, excludePath);
  const contents = existsSync(absoluteExcludePath)
    ? readFileSync(absoluteExcludePath, "utf8")
    : "";

  if (contents.split(/\r?\n/).some((line) => line.trim() === "/temp/")) {
    return [];
  }

  return ["local .git/info/exclude must contain /temp/ while temp/ exists"];
}

function checkRepositoryContent() {
  const paths = gitPaths("ls-files", "--cached", "--others", "--exclude-standard", "-z");
  const findings = [];
  const ignoredRoots = [".git/", "node_modules/", "workbench/"];

  for (const relativePath of paths) {
    const normalizedPath = relativePath.replaceAll("\\", "/");
    if (ignoredRoots.some((root) => normalizedPath.startsWith(root))) {
      continue;
    }

    const absolutePath = join(repositoryRoot, relativePath);
    if (!existsSync(absolutePath)) {
      continue;
    }

    const content = readFileSync(absolutePath);
    if (content.includes(0)) {
      continue;
    }

    const text = content.toString("utf8");
    for (const finding of scanText(text)) {
      findings.push(`${normalizedPath}:${finding.line} ${finding.category}`);
    }
  }

  return findings;
}

export function checkRepository() {
  return [
    ...checkTrackedTemporaryFiles(),
    ...checkLocalExclude(),
    ...checkRepositoryContent()
  ];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkRepository();

  if (errors.length > 0) {
    console.error("Repository checks failed:");
    for (const error of errors) {
      console.error(`- ${error}`);
    }
    process.exitCode = 1;
  } else {
    console.log("Repository privacy and temporary-file checks passed.");
  }
}
