import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createPlaytestMcpServer } from "./playtestMcpServer.js";

serveStdio(() => createPlaytestMcpServer());
