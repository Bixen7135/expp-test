type ServiceConfig = {
  name: string;
  cwd: string;
  script: string;
};

const services: ServiceConfig[] = [
  {
    name: "backend",
    cwd: "backend",
    script: "dev",
  },
  {
    name: "frontend",
    cwd: "frontend",
    script: "dev",
  },
];

const bunExecutable = process.execPath;

const children = services.map((service) =>
  Bun.spawn({
    cmd: [bunExecutable, "run", service.script],
    cwd: service.cwd,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  })
);

let isShuttingDown = false;

const shutdown = (exitCode = 0) => {
  if (isShuttingDown) return;
  isShuttingDown = true;

  for (const child of children) {
    if (child.exitCode === null) {
      child.kill();
    }
  }

  setTimeout(() => process.exit(exitCode), 200);
};

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => shutdown(0));
}

const exits = children.map(async (child, index) => {
  const code = await child.exited;
  return { code, index };
});

const firstExit = await Promise.race(exits);
const firstService = services[firstExit.index];

if (!isShuttingDown) {
  if (firstExit.code !== 0) {
    console.error(
      `\n[dev:all] Service "${firstService.name}" exited with code ${firstExit.code}. Stopping all services.`
    );
    shutdown(firstExit.code);
  } else {
    console.log(
      `\n[dev:all] Service "${firstService.name}" stopped. Stopping all services.`
    );
    shutdown(0);
  }
}
