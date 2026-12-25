package io.github.sined1010.kandleos;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.atomic.AtomicInteger;

/** Requests to the PC may reach a stranger at a saved address: no redirect, no endless and no trickled answer. */
public class PcPostTest {
    private interface Answer { void write(OutputStream out) throws Exception; }

    private static final class Host implements AutoCloseable {
        final ServerSocket server = new ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"));
        final AtomicInteger asked = new AtomicInteger();

        Host(Answer answer) throws IOException {
            Thread t = new Thread(() -> {
                while (true) {
                    try (Socket s = server.accept()) {
                        asked.incrementAndGet();
                        InputStream in = s.getInputStream();
                        // Up to the end of the test's one body.
                        for (StringBuilder b = new StringBuilder(); b.indexOf("ask") < 0; ) b.append((char) in.read());
                        answer.write(s.getOutputStream());
                    } catch (Exception e) {
                        if (server.isClosed()) return;
                    }
                }
            });
            t.setDaemon(true);
            t.start();
        }

        String url() { return "http://127.0.0.1:" + server.getLocalPort() + "/k"; }

        @Override
        public void close() throws IOException { server.close(); }
    }

    private static void put(OutputStream out, String s) throws IOException {
        out.write(s.getBytes("UTF-8"));
        out.flush();
    }

    @Test
    public void aNormalAnswerComesComplete() throws Exception {
        try (Host h = new Host(out -> put(out, "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nh€l"))) {
            assertEquals("h€l", PcPost.send(h.url(), "ask", 2000, 5));
        }
    }

    @Test
    public void aRedirectIsNotFollowed() throws Exception {
        try (Host target = new Host(out -> put(out, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nno"));
             Host h = new Host(out -> put(out, "HTTP/1.1 302 Found\r\nLocation: " + target.url() + "\r\nContent-Length: 0\r\n\r\n"))) {
            assertNull(PcPost.send(h.url(), "ask", 2000, 100));
            assertEquals(0, target.asked.get());
        }
    }

    @Test
    public void anEndlessAnswerStopsAtTheLimit() throws Exception {
        try (Host h = new Host(out -> {
            put(out, "HTTP/1.1 200 OK\r\n\r\n");
            for (byte[] piece = new byte[8192]; ; ) out.write(piece);
        })) {
            fails(h, 2000);
        }
    }

    @Test(timeout = 20_000)
    public void aTrickledAnswerEndsAtTheDeadline() throws Exception {
        // Each byte would start the read timeout anew: in the body, and before it in the headers.
        for (String head : new String[] {"HTTP/1.1 200 OK\r\n\r\n", "HTTP/1.1 200 OK\r\nX-Slow: "}) {
            try (Host h = new Host(out -> {
                put(out, head);
                while (true) {
                    put(out, "x");
                    Thread.sleep(50);
                }
            })) {
                long start = System.currentTimeMillis();
                // By this name the pairing page says "no answer" instead of "no connection".
                assertTrue(fails(h, 300) instanceof java.net.SocketTimeoutException);
                long took = System.currentTimeMillis() - start;
                assertTrue("took " + took, took < 5000);
            }
        }
    }

    private static IOException fails(Host h, int timeoutMs) {
        try {
            PcPost.send(h.url(), "ask", timeoutMs, 1 << 20);
        } catch (IOException expected) {
            return expected;
        }
        throw new AssertionError("answer taken");
    }
}
