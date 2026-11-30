# Hostile inputs

Files used by `test/hostile-input.test.mjs`. Each one is crafted to attack an import path:
external entities, entity expansion, markup in labels, script-scheme links. None of them may
execute, expand or leak anything once imported.
