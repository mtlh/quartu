use quartu::api::hello_get::handler;

#[tokio::main]
async fn main() {
    let response = handler().await;
    print!("{response}");
}
