// The engine that componentize-js builds with has no Intl, which core/text.ts takes text
// apart with. This brings the one part that is used, by the same rule of Unicode's (UAX #29).
// A component's entry imports it first, before anything that needs it.

import { Segmenter } from "unicode-segmenter/intl-adapter";

const { Intl: own = {} } = globalThis as { Intl?: object };
if (!("Segmenter" in own)) Object.assign(globalThis, { Intl: Object.assign(own, { Segmenter }) });
