FROM rust:1.100.1-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY crates ./crates
ARG RENDER_GIT_COMMIT=""
ARG FIRE_BUILD_COMMIT=""
RUN FIRE_BUILD_COMMIT="${FIRE_BUILD_COMMIT:-$RENDER_GIT_COMMIT}" cargo build --locked --release -p fire-web

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/fire-web /usr/local/bin/fire-web
USER 65534:65534
ENV FIRE_LISTEN=0.0.0.0:8080
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/fire-web"]
