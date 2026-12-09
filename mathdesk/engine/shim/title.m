## Set the title of the plot.
function title (txt)
  if (nargin != 1 || ! ischar (txt))
    print_usage ();
  endif
  __mdfig__ ("set", "title", txt);
  __mdfig__ ("emit");
endfunction
