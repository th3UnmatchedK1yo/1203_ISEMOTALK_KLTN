"""Test the private Compose setup against a temporary CI-only Prometheus metric."""

import base64
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path


def get(path):
    key = "admin:" + os.environ["ISEMO_GRAFANA_PASSWORD"]
    auth = "Basic " + base64.b64encode(key.encode()).decode()
    req = urllib.request.Request("http://127.0.0.1:13001/api/" + path, headers={"Authorization": auth})
    with urllib.request.urlopen(req, timeout=4) as response:
        return json.load(response)


def main():
    expected = {json.loads(p.read_text())["uid"] for p in Path(__file__).parent.glob("boards/*.json")}
    if len(expected) != 4:
        raise SystemExit("Expected four different dashboards")
    error = "waiting for Grafana"
    for _ in range(35):
        try:
            if not expected <= {d.get("uid") for d in get("search?type=dash-db")}:
                error = "missing provisioned dashboards"
            else:
                proxy = "datasources/proxy/uid/isemo-prom/api/v1/query?query=isemo_ci_ready"
                data = get(proxy)["data"]["result"]
                if data and float(data[0]["value"][1]) == 1:
                    print("PASS four dashboards and private snapshot to Prometheus to Grafana")
                    return
                error = "no live scraped CI metric"
        except urllib.error.HTTPError as exc:
            error = f"Grafana HTTP {exc.code}"
        except (OSError, ValueError, KeyError) as exc:
            error = type(exc).__name__
        time.sleep(2)
    raise SystemExit(error)


if __name__ == "__main__":
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise SystemExit("Only for a disposable CI stack")
    main()
