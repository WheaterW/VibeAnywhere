package app.vibeanywhere.android;

import java.net.Socket;
import java.net.URI;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;

public final class BrowserReportTest {
    static String get(URI url, String path, String host) throws IOException {
        try (Socket socket = new Socket(url.getHost(), url.getPort())) {
            socket.setSoTimeout(3000);
            socket.getOutputStream().write(("GET " + path + " HTTP/1.1\r\nHost: " + host
                    + "\r\nCookie: workspace=private\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int n;
            while ((n = socket.getInputStream().read(buffer)) != -1) body.write(buffer, 0, n);
            return body.toString("UTF-8");
        }
    }

    public static void main(String[] args) throws Exception {
        try (BrowserReport report = new BrowserReport()) {
            URI url = URI.create(report.url());
            if (!"127.0.0.1".equals(url.getHost())) throw new AssertionError("loopback only");
            String html = "<h1>报告</h1>";
            FutureTask<Void> server = new FutureTask<>(() -> { report.serve(html.getBytes(StandardCharsets.UTF_8)); return null; });
            new Thread(server).start();
            if (!get(url, "/", url.getAuthority()).isEmpty()) throw new AssertionError("wrong path");
            if (!get(url, url.getPath(), "external.test").isEmpty()) throw new AssertionError("wrong host");
            String response = get(url, url.getPath(), url.getAuthority());
            if (!response.endsWith("\r\n\r\n" + html) || response.contains("private")
                    || !response.contains("Cache-Control: no-store") || !response.contains("Referrer-Policy: no-referrer"))
                throw new AssertionError("unexpected response");
            server.get(3, TimeUnit.SECONDS);
            try {
                get(url, url.getPath(), url.getAuthority());
                throw new AssertionError("reusable handoff");
            } catch (java.net.ConnectException expected) {}
        }
        System.out.println("One-use browser handoff passed");
    }
}
