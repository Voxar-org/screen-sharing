#!/usr/bin/env node
import { tokenCommand, USAGE } from './tokenCli.js'

tokenCommand(process.argv.slice(2), process.env).then(
  (out) => console.log(out),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    console.error(USAGE)
    process.exit(1)
  },
)
