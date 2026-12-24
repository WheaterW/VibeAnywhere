package app.vibeanywhere.android;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

public final class DownloadTest {
    private static void check(boolean result, String description) {
        if (!result) throw new AssertionError(description);
    }

    interface Handler {
        void handle(HttpExchange exchange, int request) throws IOException;
    }

    private static HttpServer serve(Handler handler) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        AtomicInteger requests = new AtomicInteger();
        server.createContext("/api/file-download", exchange -> {
            try {
                handler.handle(exchange, requests.getAndIncrement());
            } finally {
                exchange.close();
            }
        });
        server.start();
        return server;
    }

    private static URL url(HttpServer server) throws IOException {
        return new URL("http://127.0.0.1:" + server.getAddress().getPort() + "/api/file-download?path=/big.bin");
    }

    private static void attached(HttpExchange exchange, String tag) {
        exchange.getResponseHeaders().add("Content-Type", "application/octet-stream");
        exchange.getResponseHeaders().add("Content-Disposition", "attachment; filename*=UTF-8''big.bin");
        exchange.getResponseHeaders().add("ETag", tag);
        exchange.getResponseHeaders().add("Accept-Ranges", "bytes");
    }

    private static void resumesAfterInterruption() throws Exception {
        byte[] payload = new byte[20000];
        for (int i = 0; i < payload.length; i++) payload[i] = (byte) (i * 31 + 7);
        List<String> ranges = new ArrayList<>();
        HttpServer server = serve((exchange, request) -> {
            String range = exchange.getRequestHeaders().getFirst("Range");
            ranges.add(range == null ? "full" : range);
            attached(exchange, "\"v1\"");
            int start = 0;
            if (range != null) {
                check("\"v1\"".equals(exchange.getRequestHeaders().getFirst("If-Range")), "if-range validator");
                start = Integer.parseInt(range.substring(6, range.length() - 1));
                exchange.getResponseHeaders().add("Content-Range",
                        "bytes " + start + "-" + (payload.length - 1) + "/" + payload.length);
            }
            int length = payload.length - start;
            exchange.sendResponseHeaders(range == null ? 200 : 206, length);
            OutputStream body = exchange.getResponseBody();
            // The first response stops mid-stream so the client has to resume from the last byte.
            body.write(payload, start, request == 0 ? 6000 : length);
            body.flush();
            if (request != 0) body.close();
        });
        File target = File.createTempFile("vibe-download-test", ".bin");
        target.deleteOnExit();
        List<WorkspaceFileDownload.Phase> phases = new ArrayList<>();
        try {
            WorkspaceFileDownload.receive(url(server), "workbench=test", target,
                    (phase, received, total) -> phases.add(phase));
        } finally {
            server.stop(0);
        }
        check(Arrays.equals(Files.readAllBytes(target.toPath()), payload), "resumed file matches");
        check(ranges.equals(Arrays.asList("full", "bytes=6000-")), "resumes at the interrupted offset: " + ranges);
        check(phases.contains(WorkspaceFileDownload.Phase.RESUMING), "reports resuming");
    }

    private static void restartsWhenTheFileChanges() throws Exception {
        byte[] original = "first version".getBytes(StandardCharsets.UTF_8);
        byte[] updated = "second version with more bytes".getBytes(StandardCharsets.UTF_8);
        List<String> ranges = new ArrayList<>();
        HttpServer server = serve((exchange, request) -> {
            String range = exchange.getRequestHeaders().getFirst("Range");
            ranges.add(range == null ? "full" : range);
            if (request == 0) {
                attached(exchange, "\"v1\"");
                exchange.sendResponseHeaders(200, original.length);
                OutputStream body = exchange.getResponseBody();
                body.write(original, 0, 5);
                body.flush();
                return;
            }
            // The validator no longer matches, so the server answers with the full new file.
            attached(exchange, "\"v2\"");
            exchange.sendResponseHeaders(200, updated.length);
            OutputStream body = exchange.getResponseBody();
            body.write(updated);
            body.close();
        });
        File target = File.createTempFile("vibe-download-test", ".bin");
        target.deleteOnExit();
        List<WorkspaceFileDownload.Phase> phases = new ArrayList<>();
        try {
            WorkspaceFileDownload.receive(url(server), "workbench=test", target,
                    (phase, received, total) -> phases.add(phase));
        } finally {
            server.stop(0);
        }
        check(Arrays.equals(Files.readAllBytes(target.toPath()), updated), "replaced file wins over the stale draft");
        check(ranges.equals(Arrays.asList("full", "bytes=5-")), "asks to resume before restarting: " + ranges);
        check(phases.contains(WorkspaceFileDownload.Phase.RESTARTING), "reports restarting");
    }

    private static void rejectsNonWorkspaceResponses() throws Exception {
        HttpServer server = serve((exchange, request) -> {
            byte[] body = "<html>login</html>".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "text/html");
            exchange.sendResponseHeaders(200, body.length);
            OutputStream output = exchange.getResponseBody();
            output.write(body);
            output.close();
        });
        File target = File.createTempFile("vibe-download-test", ".bin");
        target.deleteOnExit();
        boolean rejected = false;
        try {
            WorkspaceFileDownload.receive(url(server), "workbench=test", target,
                    (phase, received, total) -> {});
        } catch (IOException expected) {
            rejected = true;
        } finally {
            server.stop(0);
        }
        check(rejected, "login pages are not saved as downloads");
    }

    public static void main(String[] args) throws Exception {
        resumesAfterInterruption();
        restartsWhenTheFileChanges();
        rejectsNonWorkspaceResponses();
        System.out.println("Android download resume checks passed");
    }
}
