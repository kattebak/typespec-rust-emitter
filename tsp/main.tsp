import "../dist/index.js";

using TypeSpec.Reflection;

namespace Kattebak.Rust;

/** The command an operation is, such as `"labels list"`. */
extern dec commandName(target: Operation, name: valueof string);

/** The fields a command prints as a table, for an operation that answers a list. */
extern dec commandColumns(target: Operation, ...columns: valueof string[]);
