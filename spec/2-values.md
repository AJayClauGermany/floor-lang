# Values

## Kinds

- **[value.kinds]** *(candidate)* A value is a number, a text, a boolean, a list, a record, a constructor with its arguments, an actor, or a function. Values never change.
- **[value.number]** *(candidate)* A number is a 64-bit float (IEEE 754 binary64), and `+ - * /` round to the nearest one, with ties to even.
- **[value.text]** *(candidate)* A text is a sequence of Unicode characters (scalar values). How it is stored doesn't show.
- **[value.text.length]** `len` and all else that counts or takes apart a text goes by the characters a reader sees: extended grapheme clusters, [UAX #29](https://unicode.org/reports/tr29/). `\r\n` is an exception, and is two.
- **[value.text.unicode]** *(open)* Which version of Unicode decides that. A new emoji can be one character in one runtime and two in another.
- **[value.number.finite]** *(candidate)* Every number is finite. A calculation that is too large for one, such as `1e308 * 10`, or that has no answer, is an error.

## Equality

- **[equal.structure]** *(candidate)* Two values are equal if they are of the same kind and have the same parts. Lists have the same elements in the same order, records the same fields with equal values in any order, and constructors the same name and arguments.
- **[equal.text]** *(candidate)* Two texts are equal if they are the same sequence of characters by [value.text]. `"é"` as one character and as an `e` with an accent are different, though both have length 1.
- **[equal.zero]** *(candidate)* There is one zero: `0 = -0`, and nothing tells them apart.
- **[equal.function]** Two functions with a name are equal if it is the same one. Two lambdas are if they are written the same and hold the same values.

## Order

`<` and `>` compare two values. The same order, extended to values of different kinds, decides how the rows of a relation are gone through, so it shows in lists made from facts.

- **[order.same-kind]** `<`, `>`, `<=` and `>=` compare two numbers, two texts, two booleans, two lists, or two constructors of one type that has no fields. Two values of different kinds, such as a number and a text, are an error.
- **[order.others]** *(open)* `<` between two actors, two records, or constructors with fields. JavaScript compares two that have the same name or kind, and refuses others.
- **[order.number]** *(candidate)* Numbers are in order of size, and `false` is before `true`.
- **[order.text]** *(candidate)* Texts are compared character by character, by Unicode number, as UTF-8 orders them. If one is the start of the other, it is first. So capitals are before small letters, and `"\u{1D4B3}"` is after `"\u{FF5E}"`.
- **[order.list]** *(candidate)* Lists are compared element by element, and if one is the start of the other, it is first.
- **[order.constructor]** *(candidate)* Constructors of one type are in the order the type declares them, and two of the same one are compared by their arguments, from left to right.
- **[order.constructor.types]** The prelude's types are in the order `Some`, `None` and `Ok`, `Error`, so what is missing comes last. Constructors of different types are in the order of the types' names.
- **[order.kinds]** Between kinds, for rows only: booleans, numbers, texts, actors, constructors, lists, records, functions.
- **[order.actor]** Actors are in the order of their names, where a number at the end counts as a number: `@ana`, `@p`, `@p2`, `@p10`. What is before the number is compared first, as a text.
- **[order.record]** Records are compared field by field, with the fields in the order of their names: first by name, then by value. If one is the start of the other, it is first. So `{a: 9}` is before `{a: 10}`, and that before `{b: 1}`.

## Calculating

- **[math.zero]** *(candidate)* Dividing by zero is an error, with `/` and with `%`.
- **[math.remainder]** *(candidate)* `a % b` has the sign of `b`, and is `a` minus a whole number of times `b`: `-7 % 3` is `2` and `7 % -3` is `-2`.
- **[math.kinds]** *(candidate)* `- * / %` and unary `-` take numbers only. Anything else is an error.
- **[text.plus]** `+` adds two numbers. If one side is a text, it joins the [display form](#written-out) of both. Any other pair is an error.
- **[text.join]** *(candidate)* `++` joins two texts or two lists. Any other pair is an error.

## Written out

- **[show.display]** The display form of a text is itself. That of any other value is its source form. `"{x}"`, `+` with a text and `str(x)` use the display form.
- **[show.source]** The source form, which `show(x)` gives, is how the value is written in a program: texts in quotes with `\"`, `\\`, `\{`, `\n`, `\r`, `\t` escaped and other characters below U+0020 as `\u{1}`, `[1, 2]`, `{a: 1}` with the fields in the order they were given, `Some(3)`, `None`, `@ana`. So texts inside a list have quotes in both forms.
- **[show.function]** *(open)* How a function is written. JavaScript gives its name, and `<fn lambda>` if it has none.
- **[show.number]** A number is rounded to six decimals, halves up, without zeros at the end: `1 / 3` is `0.333333` and `2.50` is `2.5`. A whole number has no point.
- **[show.number.large]** A whole number is written with all its digits, however large: the fewest that say which number it is, and then zeros. `1e21` is `1000000000000000000000`.
