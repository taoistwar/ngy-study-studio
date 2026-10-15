import asyncio
from dataclasses import dataclass


@dataclass
class Request:
    user_id: str
    text: str


@dataclass
class Response:
    user_id: str
    reply: str


class SimpleBus:
    def __init__(self):
        self.inbound: asyncio.Queue[Request] = asyncio.Queue()
        self.outbound: asyncio.Queue[Response] = asyncio.Queue()

    async def publish_inbound(self, msg: Request) -> None:
        await self.inbound.put(msg)

    async def consume_inbound(self) -> Request:
        return await self.inbound.get()

    async def publish_outbound(self, msg: Response) -> None:
        await self.outbound.put(msg)

    async def consume_outbound(self) -> Response:
        return await self.outbound.get()


async def channel(bus: SimpleBus):
    """模拟用户频道：发送请求，接收响应"""
    await bus.publish_inbound(Request("user-1", "你好"))
    await bus.publish_inbound(Request("user-2", "天气怎么样"))

    for _ in range(2):
        resp = await bus.consume_outbound()
        print(f"[频道] 收到回复 [{resp.user_id}]: {resp.reply}")


async def agent(bus: SimpleBus):
    """模拟智能体：处理请求，生成响应"""
    for _ in range(2):
        req = await bus.consume_inbound()
        print(f"[智能体] 处理请求 [{req.user_id}]: {req.text}")
        await asyncio.sleep(0.2)  # 模拟处理耗时
        await bus.publish_outbound(Response(req.user_id, f"已收到：{req.text}"))


async def main():
    bus = SimpleBus()
    await asyncio.gather(channel(bus), agent(bus))


asyncio.run(main())
