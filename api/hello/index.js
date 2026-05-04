const { spawn } = require("child_process");

module.exports = (req, res) => {
  const child = spawn("./hello", [], {
    cwd: __dirname,
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout.pipe(res);
  child.stderr.pipe(process.stderr);
};
