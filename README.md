# opencode-discovery-models

Plugin para **OpenCode 2** que descubre automáticamente los modelos de un proveedor (`/v1/models`) y completa lo que el proveedor no publica: precios, ventana de contexto, tipos de entrada (texto, imagen, audio, video, pdf) y niveles de esfuerzo de razonamiento.

## Instalación

Requisitos: Node.js 20+, Git y OpenCode 2.

```bash
git clone https://github.com/10Oliver/opencode-discovery-models.git
cd opencode-discovery-models
npm install
npm run build
```

Registra el plugin en `~/.config/opencode/opencode.json`, con la ruta absoluta de la carpeta clonada:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["file:///RUTA/ABSOLUTA/opencode-discovery-models"]
}
```

Activa el descubrimiento en cada proveedor que quieras:

```json
{
  "providers": {
    "mi-gateway": {
      "activation": "enabled",
      "package": "@opencode/ai/providers/openai-compatible",
      "name": "Mi Gateway",
      "settings": {
        "baseURL": "https://mi-gateway.example.com/v1",
        "apiKey": "{env:MI_GATEWAY_API_KEY}",
        "modelsDiscovery": { "enabled": true }
      }
    }
  }
}
```

Recarga la configuración y comprueba los modelos:

```bash
opencode reload
opencode models
```

Para actualizar el plugin: `git pull && npm install && npm run build && opencode reload`.

## Comprobar sin abrir OpenCode

```bash
npm run inspect
```

Muestra una tabla con precio, contexto, tipos de entrada y niveles de esfuerzo de cada modelo descubierto. Acepta como argumento la ruta de otro `opencode.json`.

## Tipos de entrada y esfuerzo

Siempre manda lo que publica el proveedor. Si no lo publica, el plugin lo completa en este orden:

1. Tipos de entrada: `models.dev`, luego LiteLLM y, por último, los flags del proveedor (`supports_vision`, etc.).
2. Niveles de esfuerzo: `models.dev` y luego LiteLLM.

Si el proveedor indica explícitamente que no soporta razonamiento o esfuerzo (`reasoning: false`, `effort.supported: false`), no se usa ningún respaldo.

Opciones dentro de `modelsDiscovery`:

| Opción | Efecto |
| --- | --- |
| `inputModalitiesFromLiteLLM` | `false` desactiva el respaldo. Un `litellm_provider` (o lista) usa solo LiteLLM con coincidencia exacta de proveedor e id. |
| `reasoningFromLiteLLM` | Igual que la anterior, para los niveles de esfuerzo. |
| `reasoningVariants` | `false` desactiva la creación de variantes de esfuerzo. |
| `variantOptionKey` | Nombre de la opción de cada variante. Por defecto `reasoningEffort`. |

Lo que declares a mano en `models` del proveedor tiene prioridad sobre lo descubierto.

## Otras opciones

`endpoint`, `apiKey`, `apiKeyEnv`, `headers`, `providerTimeoutMs`, `maxContext`, `safetyMargin`, `pricingUnit`, `includeRegex`, `excludeRegex`, `cache`, `priceCatalog` y `debug`. Todas van dentro de `modelsDiscovery` y están tipadas en [`src/types.ts`](src/types.ts).

## Desarrollo

```bash
npm run typecheck
npm test
```
