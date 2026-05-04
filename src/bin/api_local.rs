use axum::serve;
use axum::{routing::get, Router};
use std::net::SocketAddr;
use tokio::net::TcpListener;

use quartu::api::hello_get;

#[tokio::main]
async fn main() {
    // Build the Axum router
    let app = Router::new().route("/api/hello", get(hello_get::handler));

    // Bind to localhost:3000
    let addr = SocketAddr::from(([127, 0, 0, 1], 3000));
    println!("Local API running at http://{}/api/hello", addr);

    // Start the server
    let listener = TcpListener::bind(addr).await.unwrap();
    serve(listener, app).await.unwrap();
}
