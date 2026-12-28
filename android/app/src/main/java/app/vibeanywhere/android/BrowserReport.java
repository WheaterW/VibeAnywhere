package app.vibeanywhere.android;

import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** A single in-memory document. No file access, workspace cookies or tunnel forwarding. */
final class BrowserReport implements AutoCloseable {
    private final ServerSocket listener;
    private final String path = "/" + UUID.randomUUID() + "/report.html";
    private final String host;

    BrowserReport() throws IOException {
        listener = new ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"));
        host = "127.0.0.1:" + listener.getLocalPort();
    }

    String url() { return "http://" + host + path; }

    private boolean matches(Socket socket) throws IOException {
        BufferedInputStream input = new BufferedInputStream(socket.getInputStream());
        StringBuilder header = new StringBuilder();
        while (header.length() < 16384) {
            int ch = input.read();
            if (ch < 0) return false;
            header.append((char)ch);
            int length = header.length();
            if (ch == '\n' && length >= 4 && header.substring(length-4).equals("\r\n\r\n")) {
                String[] lines = header.toString().split("\r\n");
                if (!lines[0].equals("GET " + path + " HTTP/1.1")) return false;
                for (String line : lines) if (line.equalsIgnoreCase("Host: " + host)) return true;
                return false;
            }
        }
        return false;
    }

    void serve(byte[] html) throws IOException {
        while (!listener.isClosed()) {
            try (Socket socket = listener.accept()) {
                socket.setSoTimeout(1500);
                if (!matches(socket)) continue;
                OutputStream output = socket.getOutputStream();
                String headers = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n"
                        + "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n"
                        + "Content-Security-Policy: sandbox allow-scripts allow-downloads allow-forms; frame-ancestors 'none'\r\n"
                        + "Connection: close\r\nContent-Length: " + html.length + "\r\n\r\n";
                listener.close();
                output.write(headers.getBytes(StandardCharsets.US_ASCII));
                output.write(html);
                return;
            } catch (java.net.SocketTimeoutException ignored) {
                // Browsers may preconnect before requesting the document.
            }
        }
    }

    @Override public void close() {
        try { listener.close(); } catch (IOException ignored) {}
    }
}
