import {
  existsSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "orval";

const frontendDir = dirname(fileURLToPath(import.meta.url));

const openapiPath =
  process.env.OPENAPI_PATH ||
  "../../packages/api-contracts/generated/@typespec/openapi3/openapi.json";

const modelDir = join(frontendDir, "src/common/api/generate/model");

const syncModelImportProxies = () => {
  const generatedModelFiles = readdirSync(modelDir).filter((fileName) =>
    fileName.endsWith(".gen.ts"),
  );
  const generatedModelNames = new Set(
    generatedModelFiles.map((fileName) => fileName.replace(/\.gen\.ts$/, "")),
  );
  const proxyModelNames = new Set<string>(["businessErrorCodeDTO"]);
  const importPattern = /from ["']\.\/([^"']+)["'];/g;
  const proxyFiles = readdirSync(modelDir).filter(
    (fileName) => fileName.endsWith(".ts") && !fileName.endsWith(".gen.ts"),
  );

  for (const fileName of generatedModelFiles) {
    const source = readFileSync(join(modelDir, fileName), "utf8");
    const matches = source.matchAll(importPattern);

    for (const match of matches) {
      const importName = match[1];

      if (
        importName &&
        !importName.includes(".") &&
        generatedModelNames.has(importName)
      ) {
        proxyModelNames.add(importName);
      }
    }
  }

  for (const fileName of proxyFiles) {
    const modelName = fileName.replace(/\.ts$/, "");

    if (modelName !== "index" && !proxyModelNames.has(modelName)) {
      unlinkSync(join(modelDir, fileName));
    }
  }

  const modelIndexPath = join(modelDir, "index.ts");
  const modelIndexSource = `${[...generatedModelNames]
    .filter((modelName) => modelName !== "index")
    .sort()
    .map((modelName) => `export * from "./${modelName}.gen.ts";`)
    .join("\n")}\n`;

  if (
    !existsSync(modelIndexPath) ||
    readFileSync(modelIndexPath, "utf8") !== modelIndexSource
  ) {
    writeFileSync(modelIndexPath, modelIndexSource);
  }

  for (const modelName of [...proxyModelNames].sort()) {
    if (modelName === "index") continue;

    const proxyPath = join(modelDir, `${modelName}.ts`);
    const proxySource = `export * from "./${modelName}.gen.ts";\n`;

    if (
      !existsSync(proxyPath) ||
      readFileSync(proxyPath, "utf8") !== proxySource
    ) {
      writeFileSync(proxyPath, proxySource);
    }
  }
};

export default defineConfig({
  budget: {
    input: openapiPath,
    hooks: {
      afterAllFilesWrite: () => {
        syncModelImportProxies();
      },
    },
    output: {
      mode: "tags-split",
      target: "src/common/api/generate",
      schemas: "src/common/api/generate/model",
      clean: true,
      fileExtension: ".gen.ts",
      client: "react-query",
      mock: false,
      formatter: "prettier",
      propertySortOrder: "Alphabetical",
      override: {
        mutator: {
          path: "./src/common/api/fetcher.ts",
          name: "fetcher",
        },
        query: {
          useInvalidate: true,
          shouldSplitQueryKey: true,
          useOperationIdAsQueryKey: true,
        },
        components: {
          schemas: {
            suffix: "DTO",
          },
        },
        enumGenerationType: "const",
        fetch: {
          includeHttpResponseReturnType: false,
        },
      },
    },
  },
  budgetZod: {
    input: openapiPath,
    output: {
      mode: "tags-split",
      client: "zod",
      target: "src/common/api/generate",
      fileExtension: ".zod.gen.ts",
      formatter: "prettier",
    },
  },
});
