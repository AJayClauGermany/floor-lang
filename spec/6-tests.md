# Tests

- **[test.apart]** A `test` block doesn't change how the program runs. It passes if everything it expects holds.
- **[test.expect]** `expect q` holds if `q` has an answer at the last tick, and `expect not q` if it has none. `not` is about the whole query.
- **[test.at]** `expect q at 3` asks at tick 3, and `at "Dawn"` at the tick of that block, which the program has to have. If the run ended before, it doesn't hold, with or without `not`.
- **[test.always]** `expect always q` holds if `q` does at every tick, and `expect eventually q` if it does at one. With `not`, the same goes for `q` having no answer.
- **[test.when]** *(experimental)* `q at t` holds for each tick `t` at which `q` does, so a query can compare ticks.
- **[test.setup]** *(experimental)* `fact`, `spawn`, `at` and `without` in a test change the program for that test, which runs from the start with them.
- **[test.given]** *(experimental)* `q given { … }` asks `q` at the end of another run, with that setup.

How a test's failure is explained isn't specified.
