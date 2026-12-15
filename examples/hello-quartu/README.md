# Hello Quartu — example job

A minimal opt-in Quartu job: every day at 09:00 it appends a line to
`%USERPROFILE%\.quartu\example.log`.

```sh
# from the repo root
quartu -c examples/hello-quartu/.quartu.json install hello-quartu
quartu -c examples/hello-quartu/.quartu.json sync
quartu -c examples/hello-quartu/.quartu.json run hello-quartu   # run it right now
```

Then open https://quartu.matthewtlharvey.workers.dev/local — **Hello Quartu
(example)** appears with next-run and, after a run, its output/history.

Change the schedule by editing `cron` in `.quartu.json` and re-running `install`.
Remove it entirely:

```sh
quartu -c examples/hello-quartu/.quartu.json uninstall hello-quartu
quartu sync   # prunes it from the registry
```
