# Floor

For language design and roadmap work, start with [Floor's purpose](docs/purpose.md). The examples motivate general capabilities, not a fixed scope. Check the [language reference](docs/language.md) and [roadmap status](docs/relation-roadmap.md#progress) before treating a proposal as implemented or accepted. What waits for a decision is in [open questions](docs/questions.md).

What every runtime has to do is in [the specification](spec/README.md), as rules with cases in `spec/conformance/`. If you change what a program means, change the rule and its cases too, and run `npm run conform`. A rule without a mark is stable: don't change what it says without a decision. New features start *(experimental)*.
