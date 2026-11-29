import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { firstName, personInitials, splitInviteCode } from "./group-invite-view.ts";

describe("group invite view helpers", () => {
  it("takes initials from the first and last word", () => {
    assert.equal(personInitials("Elena Ruiz"), "ER");
    assert.equal(personInitials("Anna Maria de la Cruz"), "AC");
    assert.equal(personInitials("maxim"), "M");
    assert.equal(personInitials("Ольга Смирнова"), "ОС");
    assert.equal(personInitials("  "), "");
    assert.equal(personInitials(null), "");
  });

  it("takes the first name", () => {
    assert.equal(firstName("Elena Ruiz"), "Elena");
    assert.equal(firstName(""), null);
    assert.equal(firstName(null), null);
  });

  it("splits a code into two halves", () => {
    assert.deepEqual(splitInviteCode("LEAN7K2Q"), ["LEAN", "7K2Q"]);
    assert.deepEqual(splitInviteCode("ABCDE"), ["ABC", "DE"]);
  });
});
