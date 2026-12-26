from __future__ import annotations

import os
import uvicorn


def main() -> None:
    host = os.environ.get("VIDEOSIDER_HOST", "127.0.0.1")
    port = int(os.environ.get("VIDEOSIDER_PORT", "18425"))
    uvicorn.run(
        "videosider_companion.app:app",
        host=host,
        port=port,
        log_level="info",
    )


if __name__ == "__main__":
    main()
