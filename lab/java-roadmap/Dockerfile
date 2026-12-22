FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
RUN mkdir data && chown 10001:10001 data
COPY target/*.jar app.jar
USER 10001
ENTRYPOINT ["java", "-jar", "app.jar"]
