import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";

export interface Deps {
  db: Db;
  config: Config;
  now: () => Date;
}

export interface SessionUser {
  id: string;
  email: string;
}

export interface AppEnv {
  Variables: {
    deps: Deps;
    user: SessionUser;
  };
}

export type App = OpenAPIHono<AppEnv>;
