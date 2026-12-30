# syntax=docker/dockerfile:1

FROM --platform=linux/amd64 ubuntu:24.04 AS builder

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    clang \
    lld \
    gcc \
    libc6-dev \
    python3 \
    && rm -rf /var/lib/apt/lists/*

# Install official Blood 0.0.27 Linux x86_64 toolchain
ARG BLOOD_VERSION=0.0.27
RUN mkdir -p /opt/blood \
    && curl -fsSL "https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/blood-${BLOOD_VERSION}-linux-x86_64.tar.gz" \
       | tar -xz -C /opt/blood \
    && /opt/blood/blood --version

WORKDIR /src
COPY containers/blood-ql/blood/ /src/blood/
COPY src/data/corpus.json /src/corpus.json

# Compile release Blood binary + run unit tests
RUN cd /src/blood \
    && /opt/blood/blood test \
    && mkdir -p /out \
    && /opt/blood/blood build --release -o /out/interleaf-blood-ql

# Extract Strong's -> OSIS verse index from tracked BSB/KJV corpus
RUN python3 -c 'import json; from collections import defaultdict; data=json.load(open("/src/corpus.json")); idx=defaultdict(list); [idx[c.upper()].append(r[0]) for r in data["verses"] if len(r)>4 and r[4] for c in r[4]]; f=open("/out/strongs-index.tsv","w"); [f.write(f"{k}\t" + ",".join(v) + "\n") for k,v in sorted(idx.items())]; f.close(); print("Strongs codes:", len(idx))'

# Shallow-clone the open .leaf study library (keeping only catalog.json + leaf/)
ARG LIBRARY_REF=main
RUN git clone --depth 1 --branch "${LIBRARY_REF}" https://github.com/dpshde/interleaf-library.git /tmp/lib \
    && mkdir -p /out/library \
    && cp /tmp/lib/catalog.json /out/library/catalog.json \
    && mv /tmp/lib/leaf /out/library/leaf \
    && rm -rf /tmp/lib

FROM --platform=linux/amd64 ubuntu:24.04 AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /out/interleaf-blood-ql /usr/local/bin/interleaf-blood-ql
COPY --from=builder /out/strongs-index.tsv /app/strongs-index.tsv
COPY --from=builder /out/library /app/library

ENV PORT=8789
ENV INTERLEAF_LIBRARY_DIR=/app/library
ENV INTERLEAF_STRONGS_TSV=/app/strongs-index.tsv

EXPOSE 8789

CMD ["/usr/local/bin/interleaf-blood-ql"]
