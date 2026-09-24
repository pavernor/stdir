.PHONY: check install host-install site cohort clean

PY ?= python3
CONFIG ?=
URL ?= https://example.com
SLUG ?=
ACTIONS ?=
FILE ?= config/sites.example.yaml
WORKERS ?= 3
EXT_ID ?=

check:            ## verifikasi xvfb/wm/chrome/deps (docs/01 §5)
	bash scripts/setup_checks.sh

install:          ## dependensi python
	$(PY) -m pip install -r requirements.txt

host-install:     ## pasang manifest Native Messaging (butuh ID ekstensi)
	bash native_host/install.sh "$(EXT_ID)"

site:             ## ekstraksi satu situs: make site URL=... [SLUG=] [CONFIG=] [PY=] [ACTIONS=file.json]
	$(PY) pipeline/run_site.py --url $(URL) $(if $(SLUG),--slug $(SLUG),) \
		$(if $(CONFIG),--config $(CONFIG),) \
		$(if $(ACTIONS),--actions @$(ACTIONS),)

cohort:           ## kohor paralel: make cohort FILE=... WORKERS=3
	$(PY) pipeline/run_cohort.py --sites $(FILE) --workers $(WORKERS) \
		$(if $(CONFIG),--config $(CONFIG),)

clean:
	rm -rf runs
