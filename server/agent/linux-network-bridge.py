"""Trusted bridge in an isolated network namespace; no host routes or DNS.

The only Unix sockets mounted by the host forward to the per-run model gateway
and authenticated public-web proxy. The worker retains its own stdio protocol.
"""
import os
import socket
import socketserver
import subprocess
import sys
import threading


class Bridge(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


class Forward(socketserver.BaseRequestHandler):
    def handle(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as remote:
            remote.connect('/fantasy-network/%d.sock' % self.server.server_address[1])

            def copy(source, destination):
                try:
                    while True:
                        chunk = source.recv(65536)
                        if not chunk:
                            break
                        destination.sendall(chunk)
                except OSError:
                    pass
                finally:
                    try:
                        destination.shutdown(socket.SHUT_WR)
                    except OSError:
                        pass

            outgoing = threading.Thread(target=copy, args=(self.request, remote), daemon=True)
            outgoing.start()
            copy(remote, self.request)
            outgoing.join(timeout=1)


servers = []
try:
    for port in sys.argv[1].split(','):
        server = Bridge(('127.0.0.1', int(port)), Forward)
        servers.append(server)
        threading.Thread(target=server.serve_forever, daemon=True).start()
    # Python-created descriptors are close-on-exec. Never pass bridge listeners
    # to untrusted tools. Their descendants remain in bwrap's PID namespace.
    result = subprocess.run(sys.argv[2:], close_fds=True)
    sys.exit(result.returncode if result.returncode >= 0 else 128 - result.returncode)
finally:
    for server in servers:
        server.shutdown()
        server.server_close()
