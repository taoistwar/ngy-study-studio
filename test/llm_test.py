import os

from dotenv import find_dotenv, load_dotenv
from openai import OpenAI

_ = load_dotenv(find_dotenv())

client = OpenAI(
    base_url=os.environ.get("OPENAI_BASE_URL", ""),
    api_key=os.environ.get("OPENAI_API_KEY", ""),
)

completion = client.chat.completions.create(
    model=os.environ.get("OPENAI_LLM_MODEL", "gpt-4o"),
    messages=[{"role": "user", "content": "今天宝丰天气怎么样？"}],
)

print(completion.choices[0].message.content)
