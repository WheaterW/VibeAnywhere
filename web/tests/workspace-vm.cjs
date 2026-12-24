// Tests load individual app functions in VM contexts. Provide the same
// localization helpers the deferred scripts receive in the browser.
const vm = require("node:vm");
const messages = require("../static/i18n.js");
function environment(context = {}) {
  for (const [key, value] of Object.entries(messages)) {
    if (!(key in context)) context[key] = value;
  }
  return context;
}
module.exports = {
  ...vm,
  createContext: (context, options) => vm.createContext(environment(context), options),
  runInNewContext: (code, context, options) => vm.runInNewContext(code, environment(context), options),
};
