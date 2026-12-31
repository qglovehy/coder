# @coder/rag

A Node.js 24+ library for local document indexing, hybrid retrieval, and three-stage reranking. It uses SQLite and `sqlite-vec`, and accepts an embedding provider supplied by the caller.

Retrieval ranks up to 24 hybrid candidates for relevance, context, and coverage. The final check keeps strong matches first, admits close paraphrases when there is room, and skips repeated bodies. Retrieval includes complete passages, skips ones that exceed the remaining excerpt budget, and considers the next eligible passage. The default budget is 13,000 UTF-8 bytes for up to six excerpts, with the final count determined by the qualifying passages and available space.

Supply a `RagSource` with an index directory and an async iterator of `RagDocument` records. The source owns access to its originals and supplies stable document identities, optional tags, and optional chunking hints. The library handles chunking and incremental index updates. Call `RagIndex.invalidate()` after an original changes and `RagIndex.close()` when the source is retired.

CodeR uses the workspace export directly. `npm run prepare:npm --workspace @coder/rag` prepares a separate npm directory with JavaScript, type declarations, and the runtime dependency manifest. The command prints the directory and makes no registry changes.
