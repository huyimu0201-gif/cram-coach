"""Double-click to serve, or pass regular naiwa-coach arguments."""

import sys

from cram_coach.cli import main

if __name__ == "__main__":
    if len(sys.argv) == 1:
        sys.argv.append("serve")
    raise SystemExit(main())
