# Контракты megabrain-core для cortex

megabrain-core публикует пакет `@megabrain/contracts`:

```bash
pnpm add https://github.com/plavno-plavno/megabrain-core/releases/download/contracts-v0.1.0/megabrain-contracts-0.1.0.tgz
```

| Что нужно cortex | Импорт |
|---|---|
| Схема AgentSpec и структурная проверка | `@megabrain/contracts`: `AgentSpec`, `parseAgentSpec`, `specTools` |
| Сочетание политик `approval` и 25 общих примеров | `@megabrain/contracts`: `combineApproval`, `APPROVAL_COMBINATION_EXAMPLES` |
| Токены, внутренний API для runtime, события `mb.cortex.events`, хэш набора прав | `@megabrain/contracts/cortex` |
| Примеры токена полномочий перечнем и хэшем | `@megabrain/contracts/cortex`: `EXAMPLE_CAPABILITY_CLAIMS_LIST`, `EXAMPLE_CAPABILITY_CLAIMS_HASH` |
| Контрактные тесты, которые cortex должен проходить | `@megabrain/contracts/cortex-contract`: `CORTEX_CONTRACT_CASES`, `CORTEX_CONTRACT_FIXTURES` |

Контракт токенов, внутреннего API и событий принадлежит cortex, но записан в core со стороны потребителя: имена claims, адреса, коды ошибок и типы событий там предложены, так как в change `stage-1-first-launch` они не зафиксированы. Описание и список расхождений — `docs/contracts/cortex.md` в megabrain-core. Изменения — через пакет, по согласованию обеих сторон.

Контрактные тесты не зависят от фреймворка: каждый случай — асинхронная функция, бросающая исключение при нарушении. В Jest их можно подключить так:

```ts
import { CORTEX_CONTRACT_CASES } from "@megabrain/contracts/cortex-contract";

describe("cortex contract", () => {
  for (const c of CORTEX_CONTRACT_CASES) {
    it(c.name, () => c.run({ baseUrl: process.env.CORTEX_URL!, technicalToken: process.env.CORTEX_RUNTIME_TOKEN! }));
  }
});
```
