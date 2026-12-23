FROM node:24-bookworm-slim AS ui
WORKDIR /build
COPY ui/package*.json ./
RUN npm ci --no-audit --no-fund
COPY ui/ ./
RUN npm run build

FROM maven:3.9-eclipse-temurin-21 AS server
WORKDIR /build
COPY service/ ./
COPY --from=ui /build/dist ./src/main/resources/static
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp package

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=server /build/target/prism.jar ./prism.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java","-jar","/app/prism.jar"]
