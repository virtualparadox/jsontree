/**
 * Cut a release and put it live.
 *
 *   node tools/release.mjs 1.1.0
 *
 * There is no CI here and none is wanted, so this script is the gate instead.
 * It refuses to run on a dirty tree or off main, runs every test, and only
 * then tags, builds and deploys. The tag is created before the build so that
 * `git describe` inside the build reports the release rather than the distance
 * from the previous one, and it is removed again if the deploy fails, because
 * a tag that claims to be live and is not is worse than no tag at all.
 *
 * Ordinary work does not need this. `npm run deploy` still ships whatever is
 * in the tree, stamped honestly: an untagged commit builds as v1.0.0-4-ga1b2c3d
 * and uncommitted work adds -dirty. Tag when a state is worth a name.
 */
import { execFileSync, execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const run = (cmd, args = []) =>
  execFileSync(cmd, args, { cwd: root, stdio: "inherit", env: process.env });
const out = (cmd) =>
  execSync(cmd, { cwd: root, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

const die = (msg) => {
  console.error(`\n  ${msg}\n`);
  process.exit(1);
};
const step = (msg) => console.log(`\n\x1b[36m>>\x1b[0m ${msg}`);

const version = process.argv[2];
if (!version) die("Usage: node tools/release.mjs <version>, for example 1.1.0");
if (!/^\d+\.\d+\.\d+$/.test(version))
  die(`"${version}" is not a version. Three numbers, dots between.`);

const tag = `v${version}`;

// ---------------------------------------------------------------- the gate
step("Checking the tree");
if (out("git rev-parse --abbrev-ref HEAD") !== "main") die("Not on main. Release from main.");
if (out("git status --porcelain")) die("Working tree is dirty. Commit or stash first.");
if (out(`git tag --list ${tag}`)) die(`${tag} already exists. Pick another version.`);
try {
  out("git fetch --quiet origin main");
  // Being ahead of origin is fine and normal: the release pushes at the end.
  // Being behind is not, because the tag would then name a commit that does
  // not contain what is already on the remote.
  const behind = Number(out("git rev-list --count HEAD..origin/main"));
  if (behind > 0) die(`origin/main has ${behind} commit(s) you do not. Pull first.`);
} catch (err) {
  // Not being able to see origin is a reason to stop, since the release ends
  // with a push, but it should say so rather than throwing git at the wall.
  die(`Cannot compare against origin/main, and the release ends with a push.\n  ${err.message}`);
}

step("Type checking");
run("npm", ["run", "typecheck"]);

step("Parser tests");
run("npm", ["test"]);

step("Browser tests, three engines");
run("npx", ["playwright", "test"]);

// --------------------------------------------------------------- the release
step(`Tagging ${tag}`);
const pkgPath = new URL("../package.json", import.meta.url);
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
pkg.version = version;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
run("git", ["add", "package.json"]);
run("git", ["commit", "-m", `Release ${version}`]);
run("git", ["tag", "-a", tag, "-m", `Release ${version}`]);

step("Building and deploying");
try {
  run("npm", ["run", "build"]);
  run("npx", ["wrangler", "deploy"]);
} catch (err) {
  // The tag would otherwise point at something that never went out. The commit
  // stays: the version bump is real and re-running is then one command.
  run("git", ["tag", "-d", tag]);
  die(
    `Deploy failed, ${tag} removed. The version bump is still committed, so fix and re-run.\n  ${err.message}`,
  );
}

step("Pushing");
run("git", ["push", "origin", "main"]);
run("git", ["push", "origin", tag]);

const live = JSON.parse(readFileSync(new URL("../dist/version.json", import.meta.url), "utf8"));
console.log(
  `\n\x1b[32m>>\x1b[0m ${tag} is live. /version.json says ${live.version}, built ${live.built}.\n`,
);
