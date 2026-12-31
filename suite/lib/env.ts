// Prints the settings for an app that runs already, for a shell to read.
import { attachSettings } from "./harness"

for (const [name, value] of Object.entries(attachSettings())) if (value !== undefined) console.log(`export ${name}='${value}'`)
process.exit()
