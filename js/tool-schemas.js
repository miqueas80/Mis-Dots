/**
 * tool-schemas.js — Definiciones canónicas de herramientas para Function Calling / Tool Use nativo
 * (Gemini, OpenAI-compatible y Anthropic), manteniendo mínimo el número de esquemas en el prompt.
 */

const BASE_TOOLS = Object.freeze([
  {
    name: 'task_plan',
    description: 'Muestra al usuario un plan de pasos breves antes de ejecutar una tarea multi-paso.',
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          items: { type: 'string' },
          description: 'Lista ordenada de pasos breves.'
        }
      },
      required: ['steps']
    }
  },
  {
    name: 'save_memory',
    description: 'Guarda una preferencia o dato persistente del usuario para futuras sesiones.',
    parameters: {
      type: 'object',
      properties: {
        fact: { type: 'string', description: 'Dato o preferencia concisa a recordar.' }
      },
      required: ['fact']
    }
  },
  {
    name: 'calc',
    description: 'Evalúa una expresión matemática segura (aritmética, potencias, funciones Math).',
    parameters: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'Expresión matemática, ej: "(120 * 1.21) + sqrt(81)".' }
      },
      required: ['expression']
    }
  },
  {
    name: 'run_js',
    description: 'Ejecuta código JavaScript en el sandbox aislado de la Computadora del Dot (sin acceso a red/DOM) para análisis de datos, cálculos complejos, CSV/JSON y autoverificación.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Código JavaScript a ejecutar (usá return para devolver el resultado final y console.log para trazas).' }
      },
      required: ['code']
    }
  },
  {
    name: 'browse_url',
    description: 'Abre una URL pública en el Navegador de la Computadora del Dot y extrae su contenido limpio en Markdown para leerlo.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL pública https://... a navegar y leer.' }
      },
      required: ['url']
    }
  },
  {
    name: 'space_list_pages',
    description: 'Lista todas las páginas compartidas del Space colaborativo activo.',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'space_read_page',
    description: 'Lee el contenido completo de una página compartida del Space activo por título o ID.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Título o ID de la página del Space.' }
      },
      required: ['title']
    }
  },
  {
    name: 'space_write_page',
    description: 'Crea o actualiza una página Markdown compartida en el Space colaborativo activo para que el usuario y otros Dots puedan verla.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Título de la página.' },
        content: { type: 'string', description: 'Contenido completo en Markdown.' }
      },
      required: ['title', 'content']
    }
  },
  {
    name: 'mission_update_status',
    description: 'Actualiza el progreso, hito completado o estado de una Misión Autónoma en curso.',
    parameters: {
      type: 'object',
      properties: {
        mission_id: { type: 'string', description: 'ID de la misión.' },
        status: { type: 'string', enum: ['active', 'paused', 'waiting_approval', 'completed'], description: 'Nuevo estado.' },
        summary: { type: 'string', description: 'Resumen breve del avance actual.' },
        completed_milestone: { type: 'string', description: 'Texto del hito completado (opcional).' }
      },
      required: ['mission_id']
    }
  },
  {
    name: 'ask_dot',
    description: 'Delega una subtarea especializada a otro Dot del equipo (ej. Builder o Scout).',
    parameters: {
      type: 'object',
      properties: {
        target_dot: { type: 'string', description: 'Nombre del Dot destino (ej. Builder, Scout).' },
        instruction: { type: 'string', description: 'Instrucción clara con todo el contexto necesario.' }
      },
      required: ['target_dot', 'instruction']
    }
  },
  {
    name: 'fetch_url',
    description: 'Lee el contenido textual de una URL HTTP/HTTPS pública.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL pública https://... a consultar.' }
      },
      required: ['url']
    }
  },
  {
    name: 'notify',
    description: 'Envía una notificación de escritorio al usuario.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Título de la notificación.' },
        body: { type: 'string', description: 'Mensaje de la notificación.' }
      },
      required: ['title', 'body']
    }
  },
  {
    name: 'clipboard',
    description: 'Copia texto al portapapeles del usuario.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Texto a copiar.' }
      },
      required: ['text']
    }
  }
]);

const FOLDER_TOOLS = Object.freeze([
  {
    name: 'fs_list',
    description: 'Lista los archivos disponibles en la carpeta local conectada.',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'fs_read',
    description: 'Lee el contenido de un archivo de la carpeta local conectada.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Ruta relativa del archivo.' }
      },
      required: ['path']
    }
  },
  {
    name: 'fs_write',
    description: 'Crea o sobrescribe un archivo en la carpeta local conectada (crea subcarpetas si no existen).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Ruta relativa del archivo destino.' },
        content: { type: 'string', description: 'Contenido completo del archivo.' }
      },
      required: ['path', 'content']
    }
  }
]);

const VAULT_TOOLS = Object.freeze([
  {
    name: 'search_vault',
    description: 'Busca conectores o skills relevantes en la Bóveda local y devuelve solo el top-N.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Consulta de búsqueda (ej. notion, github, clima, google drive).' },
        type: { type: 'string', enum: ['connector', 'skill', 'all'], description: 'Filtro por tipo.' },
        limit: { type: 'number', description: 'Máximo de resultados (1-10).' }
      },
      required: ['query']
    }
  },
  {
    name: 'load_skill',
    description: 'Carga las instrucciones completas de una skill específica de la Bóveda.',
    parameters: {
      type: 'object',
      properties: {
        skill_id: { type: 'string', description: 'ID exacto de la skill.' }
      },
      required: ['skill_id']
    }
  },
  {
    name: 'execute_connector',
    description: 'Ejecuta un conector de la Bóveda validando parámetros y respetando confirmaciones.',
    parameters: {
      type: 'object',
      properties: {
        connector_id: { type: 'string', description: 'ID exacto del conector (obtenido vía search_vault).' },
        args: { type: 'object', description: 'Argumentos según el inputSchema del conector.' },
        confirmed: { type: 'boolean', description: 'True solo si el usuario confirmó explícitamente una acción consecuente.' }
      },
      required: ['connector_id']
    }
  },
  {
    name: 'read_ccr',
    description: 'Recupera una ventana del texto original de una referencia comprimida [CCR:id].',
    parameters: {
      type: 'object',
      properties: {
        ccrId: { type: 'string', description: 'ID de la referencia CCR.' },
        offset: { type: 'number', description: 'Offset inicial en caracteres.' },
        length: { type: 'number', description: 'Cantidad de caracteres a leer (máx. 4000).' }
      },
      required: ['ccrId']
    }
  }
]);

export function getActiveToolDefinitions({ hasFolder = false, hasVault = true } = {}) {
  return [
    ...BASE_TOOLS,
    ...(hasFolder ? FOLDER_TOOLS : []),
    ...(hasVault ? VAULT_TOOLS : [])
  ];
}

function sanitizeSchemaForGemini(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'OBJECT', properties: {} };
  const out = {};
  if (schema.type) out.type = String(schema.type).toUpperCase();
  if (schema.description) out.description = schema.description;
  if (Array.isArray(schema.enum)) out.enum = [...schema.enum];
  if (schema.items) out.items = sanitizeSchemaForGemini(schema.items);
  if (schema.properties && typeof schema.properties === 'object') {
    out.properties = {};
    for (const [k, v] of Object.entries(schema.properties)) {
      out.properties[k] = sanitizeSchemaForGemini(v);
    }
  }
  if (Array.isArray(schema.required) && schema.required.length) {
    out.required = [...schema.required];
  }
  return out;
}

export function toOpenAITools(defs) {
  return defs.map(d => ({
    type: 'function',
    function: {
      name: d.name,
      description: d.description,
      parameters: d.parameters
    }
  }));
}

export function toGeminiFunctionDeclarations(defs) {
  return defs.map(d => ({
    name: d.name,
    description: d.description,
    parameters: sanitizeSchemaForGemini(d.parameters)
  }));
}

export function toAnthropicTools(defs) {
  return defs.map(d => ({
    name: d.name,
    description: d.description,
    input_schema: d.parameters
  }));
}

export function parseToolCallArguments(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
