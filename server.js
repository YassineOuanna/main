const http = require("node:http");

const port = process.env.PORT || 8080;

http
  .createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Hello from main\n");
  })
  .listen(port, "0.0.0.0", () => console.log(`Listening on ${port}`));
