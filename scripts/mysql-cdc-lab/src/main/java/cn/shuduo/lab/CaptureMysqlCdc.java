package cn.shuduo.lab;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.debezium.engine.ChangeEvent;
import io.debezium.engine.DebeziumEngine;
import io.debezium.engine.format.Json;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.Properties;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/** Captures one disposable, loopback-only fixture. No production connector is provisioned. */
public final class CaptureMysqlCdc {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String DATA = "shuduo_cdc.shuduo_cdc_test.fixture_positions";
    private static final String TX = "shuduo_cdc.transaction";

    public static void main(String[] args) throws Exception {
        Path root = Path.of(args[0]).toAbsolutePath();
        Path journal = Path.of(args[1]).toAbsolutePath();
        boolean resume = "resume".equals(args[2]);
        String password = System.getenv("SHUDUO_CDC_CAPTURE_PASSWORD");
        if (password == null || password.isBlank() || !Files.isDirectory(root) || !Files.isDirectory(journal)
                || resume != Files.isRegularFile(root.resolve("offsets"))
                || (resume && !Files.isRegularFile(root.resolve("schema-history")))) {
            throw new IllegalArgumentException("Fixture directory and capture credential required");
        }
        var config = new Properties();
        config.setProperty("name", "shuduo-fixture");
        config.setProperty("connector.class", "io.debezium.connector.mysql.MySqlConnector");
        config.setProperty("topic.prefix", "shuduo_cdc");
        config.setProperty("database.hostname", "127.0.0.1");
        config.setProperty("database.port", "3306");
        config.setProperty("database.user", "shuduo_cdc_reader");
        config.setProperty("database.password", password);
        config.setProperty("database.server.id", "54177");
        config.setProperty("database.include.list", "shuduo_cdc_test");
        config.setProperty("table.include.list", "shuduo_cdc_test.fixture_positions");
        config.setProperty("snapshot.mode", "initial");
        config.setProperty("snapshot.locking.mode", "none");
        config.setProperty("include.schema.changes", "false");
        config.setProperty("provide.transaction.metadata", "true");
        config.setProperty("decimal.handling.mode", "string");
        config.setProperty("tombstones.on.delete", "false");
        config.setProperty("record.processing.threads", "1");
        config.setProperty("record.processing.order", "ORDERED");
        config.setProperty("offset.storage", "org.apache.kafka.connect.storage.FileOffsetBackingStore");
        config.setProperty("offset.storage.file.filename", root.resolve("offsets").toString());
        config.setProperty("schema.history.internal", "io.debezium.storage.file.history.FileSchemaHistory");
        config.setProperty("schema.history.internal.file.filename", root.resolve("schema-history").toString());
        config.setProperty("offset.flush.interval.ms", "0");

        var commits = new AtomicInteger();
        var healthy = new AtomicBoolean(true);
        var executor = Executors.newSingleThreadExecutor();
        DebeziumEngine<ChangeEvent<String, String>> engine = DebeziumEngine.create(Json.class)
                .using(config).using((success, message, error) -> healthy.set(success))
                .notifying((records, committer) -> {
                    boolean seedReady = false;
                    boolean changesReady = false;
                    for (ChangeEvent<String, String> event : records) {
                        try {
                            if (DATA.equals(event.destination()) || TX.equals(event.destination())) {
                                JsonNode decoded = JSON.readTree(event.value());
                                JsonNode payload = decoded.has("payload") ? decoded.get("payload") : decoded;
                                boolean snapshot = "r".equals(payload.path("op").asText());
                                if (snapshot && resume) {
                                    throw new IllegalStateException("Resumed connector unexpectedly emitted a new snapshot");
                                }
                                append(journal.resolve(snapshot ? "seed.jsonl" : "changes.jsonl"), payload);
                                if (snapshot && "last".equals(payload.path("source").path("snapshot").asText())) {
                                    seedReady = true;
                                }
                                if (TX.equals(event.destination()) && "END".equals(payload.path("status").asText())
                                        && payload.path("event_count").asLong() > 0
                                        && commits.incrementAndGet() == 1) {
                                    changesReady = true;
                                }
                            }
                        } catch (java.io.IOException failure) {
                            throw new java.io.UncheckedIOException(failure);
                        }
                        committer.markProcessed(event);
                    }
                    committer.markBatchFinished();
                    if (seedReady) marker(journal.resolve("seed-ready"));
                    if (changesReady) marker(journal.resolve("changes-ready"));
                }).build();
        try {
            var future = executor.submit(engine);
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(100);
            while (!future.isDone() && !Files.exists(journal.resolve("stop")) && System.nanoTime() < deadline) {
                Thread.sleep(100);
            }
            if (!Files.exists(journal.resolve("stop")) || commits.get() != 1) {
                throw new IllegalStateException("Fixture did not capture the expected committed database transaction");
            }
            engine.close();
            future.get(12, TimeUnit.SECONDS);
            if (!healthy.get()) throw new IllegalStateException("Debezium reported capture failure");
        } finally {
            executor.shutdownNow();
        }
    }

    private static void marker(Path path) {
        try {
            Files.writeString(path, "ready");
        } catch (java.io.IOException failure) {
            throw new java.io.UncheckedIOException(failure);
        }
    }

    private static void append(Path path, JsonNode payload) throws java.io.IOException {
        Files.writeString(path, JSON.writeValueAsString(payload) + System.lineSeparator(),
                StandardOpenOption.CREATE, StandardOpenOption.APPEND);
    }
}
