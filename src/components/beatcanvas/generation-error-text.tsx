const ADDRESS_PATTERN = /(https:\/\/\S+)/;

/** An error message whose addresses can be opened, such as a result to download. */
export function GenerationErrorText({ message }: { message: string }) {
  return (
    <>
      {message.split(ADDRESS_PATTERN).map((part, index) =>
        index % 2 === 1 ? (
          <a
            key={index}
            href={part}
            target="_blank"
            rel="noreferrer"
            className="break-all underline underline-offset-2"
          >
            {part}
          </a>
        ) : (
          part
        )
      )}
    </>
  );
}
