// Command devmail runs a local fake IMAP and SMTP server with a seeded
// mailbox, for trying Mail without a real account. It is a development
// helper only: the app image does not contain it.
//
//	go run ./email/devmail            # IMAP on 127.0.0.1:1143, SMTP on 127.0.0.1:1025
//
// In Mail, add a "Custom mail server" account: me@example.test, password
// "secret", both servers 127.0.0.1 with security "None".
package main

import (
	"flag"
	"log"
	"os"
	"os/signal"

	"github.com/6626-labs/UC-1-Official-apps/email/internal/fakemail"
)

func main() {
	imapAddr := flag.String("imap", "127.0.0.1:1143", "IMAP listen address")
	smtpAddr := flag.String("smtp", "127.0.0.1:1025", "SMTP listen address")
	n := flag.Int("seed", 150, "number of sample messages in INBOX")
	flag.Parse()
	s, err := fakemail.Start(*imapAddr, *smtpAddr)
	if err != nil {
		log.Fatal(err)
	}
	if err := s.Seed(*n); err != nil {
		log.Fatal(err)
	}
	log.Printf("fake IMAP on %s, SMTP on %s; user %s, password %s", s.IMAPAddr, s.SMTPAddr, fakemail.User, fakemail.Password)
	c := make(chan os.Signal, 1)
	signal.Notify(c, os.Interrupt)
	<-c
	s.Close()
}
