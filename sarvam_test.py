import os
from pathlib import Path
from sarvamai import SarvamAI

# Load .env without extra dependencies
env_path = Path(__file__).resolve().parent / ".env"
if env_path.exists():
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())

api_key = os.environ.get("SARVAM_API_KEY", "").strip()
if not api_key:
    raise RuntimeError("SARVAM_API_KEY is missing from environment or .env")

client = SarvamAI(api_subscription_key=api_key)

response = client.chat.completions(
    model="sarvam-105b-conversations",
    messages=[
        {"role": "user", "content": "Hello! Reply in one short sentence confirming you are online."}
    ],
)

print(response.choices[0].message.content)
