import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { readInstalledSystemdKey } from "../web-gateway/den-sofa-credential.mjs";
import { readServeCredential } from "../web-gateway/serve-home.mjs";

const dir = "/run/credentials/home-web-gateway.service";
const key = "a1".repeat(32);
const validMount = `25 24 0:2 / ${dir} ro,nosuid,nodev,noexec,relatime,nosymfollow - tmpfs tmpfs rw\n`;
const acl = rights => `user::${rights}\nuser:1000:${rights}\ngroup::---\nmask::${rights}\nother::---\n\n`;

test("the installed key accepts only the exact systemd mount and effective access grants", t => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const geteuid = Object.getOwnPropertyDescriptor(process, "geteuid");
  Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
  Object.defineProperty(process, "geteuid", { configurable: true, value: () => 1000 });
  t.after(() => {
    Object.defineProperty(process, "platform", platform);
    if (geteuid) Object.defineProperty(process, "geteuid", geteuid);
    else delete process.geteuid;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  let mount = validMount, dirAcl = acl("r-x"), fileAcl = acl("r--"), root = dir, fileMount = "25";
  let reads = 0, file = key + "\n", fileMode = 0o440, links = 1;
  const closed = [];
  t.mock.method(fs, "realpathSync", () => root);
  t.mock.method(fs, "lstatSync", path => ({
    isFile: () => path.endsWith(".txt"), isDirectory: () => !path.endsWith(".txt"), uid: 0, gid: 0, mode: 0o755,
  }));
  t.mock.method(fs, "openSync", (path, flags) => {
    if (fs.constants.O_NOFOLLOW) assert.ok(flags & fs.constants.O_NOFOLLOW);
    if (path === dir) return 20;
    assert.ok(path === "/proc/self/fd/20/den-sofa-gateway-key.txt" || path === dir + "/den-sofa-gateway-key.txt");
    return 21;
  });
  t.mock.method(fs, "closeSync", fd => closed.push(fd));
  t.mock.method(fs, "fstatSync", fd => ({
    isFile: () => fd === 21, isDirectory: () => fd === 20, uid: 0, gid: 0, nlink: links,
    mode: fd === 20 ? 0o550 : fileMode, size: file.length,
  }));
  t.mock.method(fs, "readFileSync", name => {
    if (name === "/proc/self/mountinfo") return mount;
    if (name === "/proc/self/fdinfo/20") return "mnt_id:\t25\n";
    if (name === "/proc/self/fdinfo/21") return `mnt_id:\t${fileMount}\n`;
    assert.equal(name, 21); reads++;
    return file;
  });
  t.mock.method(childProcess, "execFileSync", (exe, args, options) => {
    assert.equal(exe, "/usr/bin/getfacl");
    assert.equal(args.at(-1), "/proc/self/fd/3");
    return options.stdio[3] === 20 ? dirAcl : fileAcl;
  });
  syncBuiltinESMExports();
  assert.equal(readInstalledSystemdKey(dir), key);
  assert.deepEqual(closed, [21,20]);
  assert.equal(readServeCredential(dir + "/den-sofa-gateway-key.txt", /^[a-f0-9]{64}$/), "");
  assert.equal(readInstalledSystemdKey("/tmp/credentials"), "");

  for (const denied of ["user::r--\ngroup::r--\nother::---", acl("r--")+"group:123:r--\n",
                         acl("r--")+"user:1001:r--\n", acl("r--").replace("group::---", "group::r--")]) {
    fileAcl = denied;
    assert.equal(readInstalledSystemdKey(dir), "");
  }
  fileAcl = acl("r--");
  dirAcl += "default:user::rwx\n";
  assert.equal(readInstalledSystemdKey(dir), "");
  dirAcl = acl("r-x");
  for (const denied of [validMount.replace(" ro,", " rw,"), validMount.replace(",nosymfollow",""), validMount.replace(" - tmpfs", " - ext4")]) {
    mount = denied;
    assert.equal(readInstalledSystemdKey(dir), "");
  }
  mount = validMount;
  fileMount = "99";
  assert.equal(readInstalledSystemdKey(dir), "");
  fileMount = "25"; root = "/tmp/alias";
  assert.equal(readInstalledSystemdKey(dir), "");
  root = dir; links = 2;
  assert.equal(readInstalledSystemdKey(dir), "");
  links = 1; fileMode = 0o444;
  assert.equal(readInstalledSystemdKey(dir), "");
  assert.equal(reads, 1);
  fileMode = 0o440; file = key + "\n\n";
  assert.equal(readInstalledSystemdKey(dir), "");
});
