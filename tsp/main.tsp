import "../dist/index.js";

using TypeSpec.Reflection;

namespace Kattebak.Rust;

/** The command an operation is, such as `"labels list"`. */
extern dec commandName(target: Operation, name: valueof string);

/** The fields a command prints as a table, for an operation that answers a list. */
extern dec commandColumns(target: Operation, ...columns: valueof string[]);

/**
 * Leaves operations out of the command line, and only there: the client and other
 * generators keep them.
 */
extern dec notCommand(
  target: Operation | Interface | Namespace,
  reason: valueof string
);

/**
 * The values of a parameter or a field of the body with which the operation erases or
 * sends nothing. A command asks first unless every such field has one of them. A field that
 * isn't there counts as its default, and without a default the command asks.
 */
// With `numeric` in it, the compiler also takes a number that JavaScript can't hold.
extern dec harmlessWhen(
  target: ModelProperty,
  ...values: valueof (unknown | numeric)[]
);

/**
 * Next to a @harmlessWhen: only a person can confirm any other value of this field. The
 * command then asks in a terminal, and `--yes` doesn't count.
 */
extern dec needsPerson(target: ModelProperty);

/**
 * A number that is a time since 1970, which a person sees as a date. `zero` is the word for
 * 0, where that isn't a time but means something such as `"never"`.
 */
extern dec unixTime(
  target: ModelProperty | Scalar,
  unit: valueof "seconds" | "milliseconds",
  zero?: valueof string
);

/**
 * The field of an answer that counts or lists what the server didn't do. A command fails
 * unless it is 0 or empty, so it has to be a whole number or a list, and can't be optional.
 */
extern dec failureCount(target: ModelProperty);

/**
 * The values of a field of an answer that say that it failed, such as `false` for a
 * connection that was tested. The command prints the answer and fails. A field that isn't
 * there is no failure. In an answer with variants it goes on the field that tells them apart.
 */
extern dec failsWhen(
  target: ModelProperty,
  value: valueof string | boolean | numeric | EnumMember,
  ...others: valueof (string | boolean | numeric | EnumMember)[]
);
