import fs from "node:fs";
import { execFileSync } from "node:child_process";

const DIRECTORY = "/run/credentials/home-web-gateway.service";
const FILENAME = "den-sofa-gateway-key.txt";
const MOUNT_FLAGS = ["ro", "nosuid", "nodev", "noexec", "nosymfollow"];

function mountId(fd) {
  const info = fs.readFileSync(`/proc/self/fdinfo/${fd}`, "utf8");
  return /^mnt_id:\s+(\d+)$/m.exec(info)?.[1];
}

function credentialMount(fd) {
  const id = mountId(fd);
  if (!id) return false;
  return fs.readFileSync("/proc/self/mountinfo", "utf8").split("\n").some(line => {
    const [before, after] = line.split(" - ");
    const [number, , , , path, options] = before.split(" ");
    if (number !== id || path !== DIRECTORY || after?.split(" ")[0] !== "tmpfs") return false;
    const flags = new Set(options.split(","));
    return MOUNT_FLAGS.every(flag => flags.has(flag));
  });
}

function privateAcl(fd, uid, rights) {
  // getfacl inherits only the already-open resource on fd 3. Its output is metadata.
  const text = execFileSync("/usr/bin/getfacl", ["--logical", "--omit-header", "--numeric", "--", "/proc/self/fd/3"], {
    stdio: ["ignore", "pipe", "ignore", fd], env: { LC_ALL: "C" }, encoding: "utf8", timeout: 1500, maxBuffer: 4096,
  });
  const lines = text.trim().split("\n").sort();
  const allowed = [`user::${rights}`, `user:${uid}:${rights}`, "group::---", `mask::${rights}`, "other::---"].sort();
  return lines.length === allowed.length && lines.every((line, index) => line === allowed[index]);
}

// systemd's POSIX ACL mask is visible in st_mode's group bits. Admit this one
// service-private mount and key only after checking who the mask really grants access to.
export function readInstalledSystemdKey(directory) {
  if (process.platform !== "linux" || directory !== DIRECTORY) return "";
  let dir, key;
  try {
    const uid = process.geteuid();
    if (uid === 0 || fs.realpathSync(directory) !== DIRECTORY) return "";
    for (const parent of ["/run", "/run/credentials"]) {
      const s = fs.lstatSync(parent);
      if (!s.isDirectory() || s.uid !== 0 || s.gid !== 0 || (s.mode & 0o022)) return "";
    }
    const open = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
    dir = fs.openSync(directory, open | fs.constants.O_DIRECTORY);
    const d = fs.fstatSync(dir);
    if (!d.isDirectory() || d.uid !== 0 || d.gid !== 0 || (d.mode & 0o7777) !== 0o550 ||
        !credentialMount(dir) || !privateAcl(dir, uid, "r-x")) return "";
    key = fs.openSync(`/proc/self/fd/${dir}/${FILENAME}`, open);
    const f = fs.fstatSync(key);
    if (!f.isFile() || f.uid !== 0 || f.gid !== 0 || (f.mode & 0o7777) !== 0o440 || f.nlink !== 1 ||
        f.size < 64 || f.size > 66 || mountId(key) !== mountId(dir) || !privateAcl(key, uid, "r--")) return "";
    const value = fs.readFileSync(key, "utf8").replace(/\r?\n$/, "");
    return value.length === 64 && /^[a-f0-9]{64}$/.test(value) ? value : "";
  } catch {
    return "";
  } finally {
    if (key !== undefined) fs.closeSync(key);
    if (dir !== undefined) fs.closeSync(dir);
  }
}
