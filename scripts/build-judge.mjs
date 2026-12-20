import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

// Publish only public evidence. The live checkout server and databases stay on the operator's host.
const dest = await mkdtemp(resolve("apps/judge-"));
const site = resolve(process.argv[2] || "dist/harbor");
const release = join(site, "dist");
const copy = (from, to = from) =>
  cp(resolve("apps/web", from), join(dest, to), { recursive: true });

try {
  await symlink(resolve("apps/web/node_modules"), join(dest, "node_modules"), "dir");
  for (const path of [
    "package.json",
    "tsconfig.json",
    "postcss.config.mjs",
    "src/components",
    "src/demo",
    "src/assets",
    "src/lib",
    "src/app/globals.css",
    "src/app/layout.tsx",
    "src/app/icon.png",
    "src/app/favicon.ico",
    "src/app/apple-icon.png",
    "public/demo/products/jollof.webp",
  ])
    await copy(path);
  await copy("src/app/(marketing)/(content)/judge", "src/app/(public)/judge");
  await rm(join(dest, "src/app/(public)/judge/verify"), { recursive: true });
  await writeFile(
    join(dest, "next.config.mjs"),
    "export default {output:'export',images:{unoptimized:true},transpilePackages:['@novera/market-protocol','@novera/protocol'],turbopack:{root:" +
      JSON.stringify(resolve(".")) +
      "}}",
  );
  await writeFile(
    join(dest, "src/app/(public)/layout.tsx"),
    `
 import { Logo } from "@/components/ui/logo"
 import { PageFrame } from "@/components/product/page"
 import type {ReactNode} from "react"
 export default function Layout({children}:{children:ReactNode}){
 return <><header className="mx-auto flex h-[72px] max-w-[1160px] items-center justify-between px-5"><Logo priority/><a className="text-sm font-medium" href="/judge#receipts">Check receipts</a></header><PageFrame>{children}</PageFrame></>
 }`,
  );
  await writeFile(
    join(dest, "src/app/(public)/page.tsx"),
    `
 import {Hero} from "@/components/landing/hero"
 import {Showcase} from "@/components/landing/showcase"
 export default function Page(){return <><Hero/><Showcase/></>}`,
  );
  execFileSync(resolve("apps/web/node_modules/.bin/next"), ["build"], {
    cwd: dest,
    stdio: "inherit",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_EVIDENCE_ONLY: "1" },
  });
  // Refuse to mix old or stray files into the release.
  await mkdir(site, { recursive: true });
  await mkdir(release);
  await cp(join(dest, "out"), release, { recursive: true });
  process.stdout.write("Read-only release in " + release + "\n");
} finally {
  await rm(dest, { recursive: true, force: true });
}
