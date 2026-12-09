(function () {
  window.samlInitNextBox = function () {
    const note = document.getElementById("nextBoxNote");
    if (note) {
      note.textContent = "Klar til nyt modul — vælg hvad der skal ligge her.";
    }
  };

  window.samlInitNextBox();
})();
