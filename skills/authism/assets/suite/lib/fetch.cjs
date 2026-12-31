// What reroute.mjs gives to packages that ask for node-fetch.
module.exports = Object.assign((...args) => globalThis.fetch(...args), { default: (...args) => globalThis.fetch(...args), Headers, Request, Response })
