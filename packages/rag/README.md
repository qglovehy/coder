# @coder/rag

A Node.js 24+ library for local document indexing, hybrid retrieval, and two-stage reranking. It uses SQLite and `sqlite-vec`, and accepts an embedding provider supplied by the caller.

Supply a `RagSource` with an index directory and an async iterator of `RagDocument` records. The source owns access to its originals and supplies stable document identities, optional tags, and optional chunking hints. The library handles chunking and incremental index updates. Call `RagIndex.invalidate()` after an original changes and `RagIndex.close()` when the source is retired.

CodeR uses the workspace export directly. `npm run prepare:npm --workspace @coder/rag` prepares a separate npm directory with JavaScript, type declarations, and the runtime dependency manifest. The command prints the directory and makes no registry changes.
