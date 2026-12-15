"""A Python host for examples/07-embedding.floor, compiled as a typed component.

    npm run component -- examples/07-embedding.floor
    pip install wasmtime
    python component/hosts/thermostat.py dist-component/embedding/embedding.wasm

The component knows nothing about Python, and this file knows nothing about Floor:
they meet at the WIT world in dist-component/embedding/wit/world.wit. The host brings
the effects (heater, notify) and decides when ticks happen; the program brings the rules.
"""

import sys
from wasmtime import Config, Engine, Store
from wasmtime.component import Component, Linker

PKG = "floor:embedding"

engine = Engine(Config())
store = Store(engine)
linker = Linker(engine)
# No WASI: the component imports nothing but the program's effects. No clock,
# randomness, files or network; it can only compute and ask this host to act.

# What the host brings: one Python function per effect the program emits.
heaters = {}
with linker.root() as root:
    with root.add_instance(f"{PKG}/effects") as effects:
        def heater(_store, room, pct):
            heaters[room] = pct
            print(f"  host: heater in the {room} set to {pct:.0f}%")
        def notify(_store, message):
            print(f"  host: notify '{message}'")
        effects.add_func("heater", heater)
        effects.add_func("notify", notify)

with open(sys.argv[1], "rb") as f:
    instance = linker.instantiate(store, Component(engine, f.read()))

def export(iface, name):
    i = instance.get_export_index(store, f"{PKG}/{iface}")
    return instance.get_func(store, instance.get_export_index(store, name, i))

step, now = export("clock", "step"), export("clock", "now")
reading, set_target = export("inputs", "room-reading"), export("inputs", "room-set-target")
heat, fahrenheit = export("signals", "heat"), export("functions", "fahrenheit")

def tick(why):
    t = step(store)
    print(f"tick {t.number}: {why}{' (rejected by a check)' if t.rejected else ''}")

tick("start")
reading(store, "@hall", 16.0)
set_target(store, "@study", 23.0)
tick("the hall cools to 16°C, the study asks for 23°C")
print("  program: heat =", heat(store))
# a WIT result comes back as None (ok) or its error, here a string
error = reading(store, "@cellar", 10.0)
print("  program refused a reading for @cellar:", error)
reading(store, "@hall", 75.0)
tick("a broken sensor reads 75°C")
print("  program: heat =", heat(store), " fahrenheit(21) =", fahrenheit(store, 21.0))
print("host's heaters:", heaters)
